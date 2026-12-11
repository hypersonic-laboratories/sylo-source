// What every store does with sources, sensitivity and the weight of a fact, whatever it keeps underneath: each implementation's tests run it.
// The notes' own contract (store-contract.ts) reads notes without their refs; this one is about the refs.
import { planRecitation } from "@sylo/loop/recite";
import { MAX_SOURCES, type SourceExtraction, type SourceOrigin, type SourceStatus, type SourceStore, SourcesFull } from "@sylo/loop/sources";
import { type Note, NoteRefused, type NoteStore, type Store } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { digestsOf } from "./import-read-ledger.ts";
import type { WithStore } from "./store-contract.ts";

const A_MINUTE = 60_000;

/** The ids a note cites, in order. */
function cites(note: Note): string[] {
  return (note.sources ?? []).map((ref) => ref.source);
}

/** A note by its id as it is listed, or a failure. */
async function listed(notes: NoteStore, id: number): Promise<Note> {
  const found = (await notes.list({ limit: 100 })).find((note) => note.id === id);
  if (found === undefined) {
    throw new Error(`note ${id} is not kept`);
  }
  return found;
}

export function describeSourceContract(name: string, withStore: WithStore): void {
  describe(`${name}: sources`, () => {
    it("makes the source a note cites when it is kept: one entry for each fact the person writes, one conversation for your Sylo's, one import for a batch", async () => {
      await withStore(async ({ notes, sources }) => {
        const [one, two] = [
          await notes.add("Gate code is 4417", 1000, { outside: false, by: "you" }),
          await notes.add("Likes window seats", 1100, { outside: false, by: "you" }),
        ];
        const [first, second] = [await notes.add("Ana moved", 1200, { outside: false }), await notes.add("Rex is a dog", 1300, { outside: false })];
        expect(new Set([...cites(one), ...cites(two)]).size).toBe(2);
        expect(cites(first)).toEqual(cites(second));
        const imported = await notes.importLines("batch-1", "chatgpt", ["Vegetarian", "Shoe size 42"], 2000);
        const [brought, again] = imported.outcome === "done" ? imported.notes : [];
        expect(cites(brought as Note)).toEqual(cites(again as Note));
        const later = await notes.importLines("batch-1", "chatgpt", ["Ärztin am Montag"], 3000);
        expect(later.outcome === "done" ? cites(later.notes[0] as Note) : []).toEqual(cites(brought as Note));
        const kinds = await Promise.all([one, first, brought].map(async (note) => (await sources.get(cites(note as Note)[0] as string))?.kind));
        expect(kinds).toEqual(["entry", "conversation", "import"]);
        expect(await sources.get(cites(brought as Note)[0] as string)).toMatchObject({
          from: "chatgpt",
          batch: "batch-1",
          at: 2000,
          version: 1,
          state: "kept",
        });
        expect(await sources.count()).toBe(4);
      });
    });

    it("makes one message source for the facts that rest on one message, in the thread the transcript puts it in", async () => {
      await withStore(async ({ notes, sources, transcript }) => {
        const main = await transcript.admit({ from: "person", text: "Ana moved to Lisbon", clientMessageId: "c-1" }, 1000);
        const side = await transcript.admit({ from: "person", text: "Rex is a dog", clientMessageId: "c-2", thread: "side-1" }, 1100);
        const [a, b, c] = [
          await notes.add("Ana lives in Lisbon", 2000, { outside: false, seq: main.message.seq }),
          await notes.add("Ana moved this year", 2100, { outside: false, seq: main.message.seq, quote: "Ana moved to Lisbon" }),
          await notes.add("Rex is a dog", 2200, { outside: false, seq: side.message.seq, quote: "Rex is a dog" }),
        ];
        expect(cites(a)).toEqual(cites(b));
        expect(b.sources).toEqual([{ source: cites(b)[0], quote: "Ana moved to Lisbon" }]);
        expect(a.sources?.[0]?.quote).toBeUndefined();
        expect(await sources.get(cites(a)[0] as string)).toMatchObject({ kind: "message", anchor: { seq: main.message.seq } });
        const anchor = (await sources.get(cites(c)[0] as string))?.anchor;
        expect(anchor).toEqual({ thread: "side-1", seq: side.message.seq });
        expect(await sources.facts(cites(a).concat(cites(c)))).toEqual(
          new Map([
            [cites(a)[0] as string, 2],
            [cites(c)[0] as string, 1],
          ]),
        );
      });
    });

    it("makes a conversation for each occasion a caller names, found again by that occasion, anchored to its message and called by its title; none is shared across occasions", async () => {
      await withStore(async ({ notes, sources }) => {
        const run = (id: string, seq: number, title: string): { sourceOrigin: SourceOrigin } => ({
          sourceOrigin: { kind: "conversation", thread: "side-1", key: id, seq, title },
        });
        const [one, same, other, shared] = [
          await notes.add("Gate code is 4417", 1000, { outside: false, ...run("run-1", 4, "Packing") }),
          await notes.add("Ana moved", 1100, { outside: false, ...run("run-1", 4, "Packing") }),
          await notes.add("Rex is a dog", 90_000, { outside: false, ...run("run-2", 9, "Dentist") }),
          await notes.add("Likes window seats", 91_000, { outside: false }),
        ];
        expect(cites(one)).toEqual(cites(same));
        expect(cites(other)).not.toEqual(cites(one));
        expect(await sources.get(cites(one)[0] as string)).toMatchObject({
          kind: "conversation",
          at: 1000,
          anchor: { thread: "side-1", seq: 4 },
          title: "Packing",
        });
        expect(await sources.get(cites(other)[0] as string)).toMatchObject({
          kind: "conversation",
          at: 90_000,
          anchor: { thread: "side-1", seq: 9 },
          title: "Dentist",
        });
        // the one every fact of a thread shared, before occasions had their own, is still found where a caller names none
        expect(await sources.get(cites(shared)[0] as string)).toMatchObject({ kind: "conversation", at: 91_000 });
        expect((await sources.get(cites(shared)[0] as string))?.anchor).toBeUndefined();
        expect(await sources.facts(cites(one))).toEqual(new Map([[cites(one)[0] as string, 2]]));
      });
    });

    it("uses the origin a caller names, and a deleted source never takes a quote", async () => {
      await withStore(async ({ notes, sources }) => {
        const named = await notes.add("Receipt kept", 1000, {
          outside: false,
          sourceOrigin: { kind: "document", key: "doc-1", title: "Receipt" },
          quote: "ignored for a document",
        });
        const same = await notes.add("Receipt total", 1100, { outside: false, sourceOrigin: { kind: "document", key: "doc-1" } });
        expect(cites(named)).toEqual(cites(same));
        expect(await sources.get(cites(named)[0] as string)).toMatchObject({ kind: "document", key: "doc-1", title: "Receipt" });
        const side = await notes.add("Said in a thread", 1200, { outside: false, sourceOrigin: { kind: "message", thread: "t-9", seq: 4 } });
        await sources.tombstoneThread("t-9", 1300);
        const after = await notes.add("Said there too", 1400, {
          outside: false,
          sourceOrigin: { kind: "message", thread: "t-9", seq: 4 },
          quote: "words from an erased message",
        });
        expect(cites(after)).toEqual(cites(side));
        expect(after.sources).toEqual([{ source: cites(side)[0] }]);
      });
    });

    it("refuses a source to be made past the limit once no source can go, and lets go of sources nothing cites, oldest first, to make room", async () => {
      await withStore(async ({ notes, sources }) => {
        const filler = Array.from({ length: MAX_SOURCES - 1 }, (_, n) => ({
          source: `filler${String(n).padStart(16, "0")}`,
          kind: "document",
          at: 100 + n,
          version: 1,
          state: "kept" as const,
        }));
        expect(await sources.adopt(filler)).toBe(MAX_SOURCES - 1);
        const first = await notes.add("Uses the last place", 5000, { outside: false, by: "you" });
        expect(await sources.count()).toBe(MAX_SOURCES);
        expect(sources.pruned()).toBe(0);
        const second = await notes.add("Takes the place of the oldest uncited", 5100, { outside: false, by: "you" });
        expect(await sources.count()).toBe(MAX_SOURCES);
        expect(sources.pruned()).toBe(1);
        expect(sources.pruned()).toBe(0);
        expect(await sources.get(filler[0]?.source as string)).toBeUndefined();
        expect(await sources.get(filler[1]?.source as string)).toBeDefined();
        expect(cites(first)).not.toEqual(cites(second));
      });
    });

    it("refuses a new source with SourcesFull, and an import with full, when every source is cited", async () => {
      await withStore(async ({ notes, sources }) => {
        const filler = Array.from({ length: MAX_SOURCES - 1 }, (_, n) => ({
          source: `filler${String(n).padStart(16, "0")}`,
          kind: "document",
          at: 100 + n,
          version: 1,
          state: "kept" as const,
        }));
        await sources.adopt(filler);
        // Seven more refs fit on a note beside the one it was made with, so about 570 notes cite every source there is.
        let next = 0;
        for (let n = 0; next < filler.length; n++) {
          const note = await notes.add(`Note ${n}`, 1000 + n, { outside: false });
          const cited = filler.slice(next, next + 7).map(({ source }) => ({ source }));
          next += cited.length;
          await notes.edit(note.id, 1, { sources: cited }, 2000 + n, "sylo");
        }
        expect(await sources.count()).toBe(MAX_SOURCES);
        await expect(notes.add("Needs an entry of its own", 9000, { outside: false, by: "you" })).rejects.toThrow(SourcesFull);
        expect(await notes.importLines("batch-9", "paste", ["A line"], 9100)).toEqual({ outcome: "full" });
        expect(sources.pruned()).toBe(0);
      });
    }, 120_000);

    it("marks a fact sensitive when its caller says so or the floor does, on add and per imported line, and keeps the mark through a removal's put-back", async () => {
      await withStore(async ({ notes }) => {
        const [plain, floor, asked] = [
          await notes.add("Likes window seats", 1000, { outside: false, by: "you" }),
          await notes.add("Allergic to penicillin", 1100, { outside: false, by: "sylo" }),
          await notes.add("Keeps a diary", 1200, { outside: false, by: "sylo", sensitive: true }),
        ];
        expect([plain.sensitive, floor.sensitive, asked.sensitive]).toEqual([undefined, true, true]);
        const brought = await notes.importLines("b-1", "paste", ["Window seats please", "Takes medication for blood pressure"], 2000);
        expect(brought.outcome === "done" ? brought.notes.map((note) => note.sensitive) : []).toEqual([undefined, true]);
        const removed = await notes.remove({ ids: [asked.id] }, 3000);
        expect(removed).toHaveLength(1);
        const back = await notes.restore(asked.id, { text: "Keeps a diary", sensitive: true }, 3000 + A_MINUTE);
        expect(back.outcome === "done" ? back.note : undefined).toMatchObject({ sensitive: true, version: 3 });
        const bare = await notes.remove({ ids: [plain.id] }, 4000);
        const unmarked = await notes.restore(plain.id, { text: "Likes window seats" }, 4000 + A_MINUTE);
        expect(bare).toHaveLength(1);
        expect(unmarked.outcome === "done" ? unmarked.note.sensitive : "gone").toBeUndefined();
      });
    });

    it("reads the wide floor for a fact no model judged, even when a caller says sensitive is false, and only the backstop for one a model judged", async () => {
      await withStore(async ({ notes }) => {
        const [said, nothing, judged, secret] = [
          await notes.add("Wants to learn Christian Dior history", 1000, { outside: false, by: "you", sensitive: false }),
          await notes.add("Has bipolar disorder", 1100, { outside: false, by: "sylo" }),
          await notes.add("Wants to learn Christian Dior history", 1200, { outside: false, by: "import", judged: true }),
          await notes.add("Takes 20mg of sertraline", 1300, { outside: false, by: "import", judged: true }),
        ];
        expect([said.sensitive, nothing.sensitive, judged.sensitive, secret.sensitive]).toEqual([true, true, undefined, true]);
      });
    });

    it("reads only the backstop on new words a model judged, and the wide floor on any other edit", async () => {
      await withStore(async ({ notes }) => {
        const [one, two, three] = [
          await notes.add("Wants to learn fashion history", 1000, { outside: false, by: "sylo", judged: true }),
          await notes.add("Wants to learn fashion history", 1100, { outside: false, by: "sylo", judged: true }),
          await notes.add("Wants to learn fashion history", 1200, { outside: false, by: "sylo", judged: true }),
        ];
        const dior = await notes.edit(one.id, 1, { text: "Wants to learn Christian Dior history", judged: true }, 2000, "sylo");
        expect(dior).toMatchObject({ outcome: "done", note: { text: "Wants to learn Christian Dior history", version: 2 } });
        expect(dior.outcome === "done" ? dior.note.sensitive : "gone").toBeUndefined();
        const secret = await notes.edit(two.id, 1, { text: "Takes 20mg of sertraline", judged: true }, 2000, "sylo");
        expect(secret.outcome === "done" ? secret.note.sensitive : "gone").toBe(true);
        // A change nothing judged keeps the wide list, so a caller cannot soften it by naming `judged` anywhere but in a change.
        const plain = await notes.edit(three.id, 1, { text: "Wants to learn Christian Dior history" }, 2000, "sylo");
        expect(plain.outcome === "done" ? plain.note.sensitive : "gone").toBe(true);
      });
    });

    it("remembers a mark the person or a command chose, not the floor's or a model's, through a put-back, and lets the re-judge release only one nobody chose", async () => {
      await withStore(async ({ notes }) => {
        const [floor, asked, model, judged] = [
          await notes.add("Wants to learn Christian Dior history", 1000, { outside: false, by: "import" }),
          await notes.add("Keeps a diary", 1100, { outside: false, by: "you", sensitive: true }),
          await notes.add("Is hard to reach in May", 1200, { outside: false, by: "import", sensitive: true, judged: true }),
          await notes.add("Likes the film Contagion about a disease", 1300, { outside: false, by: "import", judged: true }),
        ];
        expect([floor.chosen, asked.chosen, model.chosen, judged.chosen]).toEqual([undefined, true, undefined, undefined]);
        expect([floor.sensitive, asked.sensitive, model.sensitive, judged.sensitive]).toEqual([true, true, true, undefined]);
        // The person marks a fact the model judged not sensitive: theirs.
        const marked = await notes.edit(judged.id, 1, { sensitive: true }, 2000, "you");
        expect(marked).toMatchObject({ outcome: "done", note: { sensitive: true, chosen: true } });
        // A model's verdict on a repeat marks a fact without choosing it.
        const raised = await notes.edit(floor.id, 1, { sensitive: true, judged: true, reinforce: true }, 2100, "import");
        expect(raised.outcome === "done" ? raised.note.chosen : "gone").toBeUndefined();
        // A put-back keeps what was chosen and what was not.
        await notes.remove({ ids: [asked.id, floor.id] }, 3000);
        const backAsked = await notes.restore(asked.id, { text: "Keeps a diary", sensitive: true }, 3000 + A_MINUTE);
        const backFloor = await notes.restore(floor.id, { text: "Wants to learn Christian Dior history", sensitive: true }, 3000 + A_MINUTE);
        expect(backAsked.outcome === "done" ? backAsked.note.chosen : "gone").toBe(true);
        expect(backFloor.outcome === "done" ? backFloor.note.chosen : "gone").toBeUndefined();
      });
    });

    it("lets the re-judge release a mark nobody chose and nothing else, and ends a choice with the person's unmark", async () => {
      await withStore(async ({ notes }) => {
        const [floor, asked] = [
          await notes.add("Wants to learn Christian Dior history", 1000, { outside: false, by: "import" }),
          await notes.add("Keeps a diary", 1100, { outside: false, by: "you", sensitive: true }),
        ];
        const released = await notes.edit(floor.id, floor.version, { released: true }, 4000, "sylo");
        expect(released).toMatchObject({ outcome: "done", was: { sensitive: true } });
        expect(released.outcome === "done" ? [released.note.sensitive, released.note.unmarked] : []).toEqual([undefined, undefined]);
        const kept = await notes.edit(asked.id, asked.version, { released: true }, 4000, "sylo");
        expect(kept).toMatchObject({ outcome: "done", note: { sensitive: true, chosen: true } });
        expect(kept.outcome === "done" ? kept.was : "gone").toBeUndefined();
        // Taking the mark off ends the choice.
        const unmarked = await notes.edit(asked.id, asked.version, { sensitive: false }, 5000, "you");
        expect(unmarked.outcome === "done" ? [unmarked.note.sensitive, unmarked.note.chosen, unmarked.note.unmarked] : []).toEqual([
          undefined,
          undefined,
          true,
        ]);
      });
    });

    it("sets the floor again whenever an edit changes the words, and lets only the person take the mark away", async () => {
      await withStore(async ({ notes }) => {
        const kept = await notes.add("Likes window seats", 1000, { outside: false, by: "you" });
        const edited = await notes.edit(kept.id, 1, { text: "Takes antidepressants" }, 2000, "sylo");
        expect(edited).toMatchObject({ outcome: "done", note: { sensitive: true, version: 2 } });
        await expect(notes.edit(kept.id, 2, { sensitive: false }, 3000, "sylo")).rejects.toThrow(NoteRefused);
        await expect(notes.edit(kept.id, 2, { sensitive: false }, 3000, "import")).rejects.toThrow(NoteRefused);
        // A correction by your Sylo of a marked fact leaves it marked, even when the words are no longer in the floor.
        const corrected = await notes.edit(kept.id, 2, { text: "Likes the aisle" }, 3500, "sylo");
        expect(corrected).toMatchObject({ outcome: "done", note: { sensitive: true } });
        const unmarked = await notes.edit(kept.id, 3, { sensitive: false }, 4000, "you");
        expect(unmarked.outcome === "done" ? unmarked.note : undefined).toMatchObject({ version: 4, by: "sylo", changed: 3500 });
        expect(unmarked.outcome === "done" ? unmarked.note.sensitive : "gone").toBeUndefined();
        // The person's word wins over the floor in that same edit, and a mark alone leaves who wrote the words.
        const both = await notes.edit(kept.id, 4, { text: "Takes antidepressants daily", sensitive: false }, 5000, "you");
        expect(both.outcome === "done" ? both.note.sensitive : "gone").toBeUndefined();
        const marked = await notes.edit(kept.id, 5, { sensitive: true }, 6000, "you");
        expect(marked).toMatchObject({ outcome: "done", note: { sensitive: true, by: "you", changed: 5000 } });
        expect(await notes.edit(kept.id, 6, { sensitive: true }, 7000, "you")).toMatchObject({ outcome: "done", note: { version: 6 } });
      });
    });

    it("remembers that the person took the mark off a note your Sylo wrote, so no later edit by a pass marks it again, and a mark by the person or a command sets it", async () => {
      await withStore(async ({ notes }) => {
        const kept = await notes.add("Has bipolar disorder", 1000, { outside: false, by: "sylo" });
        expect(kept.sensitive).toBe(true);
        expect(await notes.edit(kept.id, 1, { sensitive: false }, 2000, "you")).toMatchObject({ outcome: "done", note: { version: 2 } });
        const words = await notes.edit(kept.id, 2, { text: "Has bipolar disorder, managed" }, 3000, "sylo");
        expect(words.outcome === "done" ? words.note.sensitive : "gone").toBeUndefined();
        expect((await notes.list({ limit: 50 })).find((note) => note.id === kept.id)?.sensitive).toBeUndefined();
        const again = await notes.edit(kept.id, 3, { text: "Has bipolar disorder, on medication" }, 4000, "import");
        expect(again.outcome === "done" ? again.note.sensitive : "gone").toBeUndefined();
        // The person's own mark, or a command your Sylo was given, sets it again and ends the memory.
        const marked = await notes.edit(kept.id, 4, { sensitive: true }, 5000, "sylo");
        expect(marked).toMatchObject({ outcome: "done", note: { sensitive: true } });
        const worded = await notes.edit(kept.id, 5, { text: "Has bipolar disorder, in remission" }, 6000, "sylo");
        expect(worded).toMatchObject({ outcome: "done", note: { sensitive: true } });
      });
    });

    it("keeps the unmark of a removed note through its put-back, unless the device marks it in the put-back", async () => {
      await withStore(async ({ notes }) => {
        const kept = await notes.add("Has bipolar disorder", 1000, { outside: false, by: "sylo" });
        await notes.edit(kept.id, 1, { sensitive: false }, 2000, "you");
        expect(await notes.remove({ ids: [kept.id] }, 3000)).toHaveLength(1);
        const back = await notes.restore(kept.id, { text: "Has bipolar disorder" }, 3000 + A_MINUTE);
        expect(back.outcome === "done" ? back.note.sensitive : "gone").toBeUndefined();
        const version = back.outcome === "done" ? back.note.version : 0;
        const worded = await notes.edit(kept.id, version, { text: "Has bipolar disorder, in remission" }, 5000 + A_MINUTE, "sylo");
        expect(worded.outcome === "done" ? worded.note.sensitive : "gone").toBeUndefined();
        expect(await notes.remove({ ids: [kept.id] }, 6000 + A_MINUTE)).toHaveLength(1);
        const marked = await notes.restore(kept.id, { text: "Has bipolar disorder", sensitive: true }, 6000 + 2 * A_MINUTE);
        expect(marked).toMatchObject({ outcome: "done", note: { sensitive: true } });
      });
    });

    it("keeps the weight of a fact and the typed key and value it states, and only the person's word pins an importance", async () => {
      await withStore(async ({ notes }) => {
        const kept = await notes.add("Ana's birthday is 12 May", 1000, {
          outside: false,
          by: "sylo",
          importance: 0.8,
          confidence: 0.6,
          seen: 2,
          lastSeen: 900,
          key: "birthday",
          value: "--05-12",
        });
        expect(kept).toMatchObject({ importance: 0.8, confidence: 0.6, seen: 2, lastSeen: 900, key: "birthday", value: "--05-12" });
        expect(await listed(notes, kept.id)).toEqual(kept);
        const pinned = await notes.edit(kept.id, 1, { importance: 0.3 }, 2000, "you");
        expect(pinned).toMatchObject({ outcome: "done", note: { importance: 0.3, importanceBy: "you", version: 2, by: "sylo" } });
        const ignored = await notes.edit(kept.id, 2, { importance: 0.9 }, 3000, "sylo");
        expect(ignored).toMatchObject({ outcome: "done", note: { importance: 0.3, importanceBy: "you", version: 2 } });
        const faded = await notes.edit(kept.id, 2, { faded: true }, 4000, "you");
        expect(faded).toMatchObject({ outcome: "done", note: { faded: true, version: 3 } });
        expect(await listed(notes, kept.id)).toMatchObject({ faded: true, importance: 0.3, importanceBy: "you", confidence: 0.6, seen: 2, lastSeen: 900 });
        // The person correcting the words takes the typed fact away; a correction that names them keeps what it names.
        const corrected = await notes.edit(kept.id, 3, { text: "Ana's birthday is 13 May" }, 5000, "you");
        expect(corrected.outcome === "done" ? corrected.note : undefined).not.toHaveProperty("key");
        expect(corrected.outcome === "done" ? corrected.note : undefined).not.toHaveProperty("value");
        await expect(notes.edit(kept.id, 4, { importance: 1.5 }, 6000, "you")).rejects.toThrow(NoteRefused);
        await expect(notes.add("x", 1, { outside: false, key: "Bad Key" })).rejects.toThrow(NoteRefused);
      });
    });

    it("keeps the day a fact was said and the kind of claim it is, through a change, a removal and a put-back, and refuses what is not a day or a kind", async () => {
      await withStore(async ({ notes }) => {
        const kept = await notes.add("Ana likes tea", 1000, { outside: false, by: "sylo", day: "2026-10-16", claim: "preference" });
        expect(kept).toMatchObject({ day: "2026-10-16", claim: "preference" });
        expect(await listed(notes, kept.id)).toEqual(kept);
        // A change that gives neither leaves them; one that gives them replaces them.
        const same = await notes.edit(kept.id, kept.version, { importance: 0.4 }, 2000, "sylo");
        expect(same).toMatchObject({ outcome: "done", note: { day: "2026-10-16", claim: "preference" } });
        const moved = await notes.edit(
          kept.id,
          same.outcome === "done" ? same.note.version : 0,
          { text: "Ana likes coffee", day: "2026-10-17", claim: "state" },
          3000,
          "sylo",
        );
        expect(moved).toMatchObject({ outcome: "done", note: { day: "2026-10-17", claim: "state" } });
        expect(await listed(notes, kept.id)).toMatchObject({ day: "2026-10-17", claim: "state" });
        // Removed and put back, they come back with the fact.
        await notes.remove({ ids: [kept.id] }, 4000);
        const back = await notes.restore(kept.id, { text: "Ana likes coffee" }, 4100);
        expect(back.outcome === "done" ? back.note : undefined).toMatchObject({ day: "2026-10-17", claim: "state" });
        // Neither is a word: a fact the person wrote has none unless something gave them.
        expect(await notes.add("Gate code is 4417", 5000, { outside: false, by: "you" })).not.toHaveProperty("day");
      });
    });

    it("refuses a day that is not a calendar day and a kind of claim that is not one of the six", async () => {
      await withStore(async ({ notes }) => {
        const kept = await notes.add("Ana likes tea", 1000, { outside: false, by: "sylo", day: "2026-10-16", claim: "preference" });
        for (const day of ["2026-02-30", "2026-13-01", "yesterday", "2026-1-5", "0050-01-01", ""]) {
          await expect(notes.add("x", 1, { outside: false, day }), day).rejects.toThrow(NoteRefused);
        }
        await expect(notes.add("x", 1, { outside: false, claim: "habit" as never })).rejects.toThrow(NoteRefused);
        await expect(notes.edit(kept.id, kept.version, { claim: "" as never }, 6000, "sylo")).rejects.toThrow(NoteRefused);
        await expect(notes.edit(kept.id, kept.version, { day: "2026-02-30" }, 6000, "sylo")).rejects.toThrow(NoteRefused);
      });
    });

    it("puts a removed fact back with the weight and the sources it had, minus their quotes and any source gone since", async () => {
      await withStore(async ({ notes, sources, transcript }) => {
        const message = await transcript.admit({ from: "person", text: "Ana moved to Lisbon", clientMessageId: "c-1" }, 1000);
        const kept = await notes.add("Ana lives in Lisbon", 2000, {
          outside: false,
          seq: message.message.seq,
          quote: "Ana moved to Lisbon",
          importance: 0.9,
          confidence: 0.7,
        });
        const [removed] = await notes.remove({ ids: [kept.id] }, 3000);
        expect(removed?.was?.sources).toEqual(kept.sources);
        const back = await notes.restore(kept.id, { text: "Ana lives in Lisbon" }, 3000 + A_MINUTE);
        expect(back.outcome === "done" ? back.note : undefined).toMatchObject({
          sources: [{ source: cites(kept)[0] }],
          importance: 0.9,
          confidence: 0.7,
          version: 3,
        });
        expect((back.outcome === "done" ? back.note : undefined)?.sources?.[0]?.quote).toBeUndefined();
        await notes.remove({ ids: [kept.id] }, 4000);
        expect(await sources.forgetFacts(cites(kept)[0] as string, 4100)).toEqual({ outcome: "done", removed: [], trimmed: [] });
        expect(await notes.restore(kept.id, { text: "Ana lives in Lisbon" }, 4200)).toEqual({ outcome: "gone" });
      });
    });
  });

  describe(`${name}: a put-back and the mark a fact had`, () => {
    it("brings a fact back marked when it was, through a client that sends no mark, whether the person or the floor marked it", async () => {
      await withStore(async ({ notes }) => {
        const [typed, floor] = [
          await notes.add("Gate code is 4417", 1000, { outside: false, by: "you", sensitive: true }),
          await notes.add("Dentist is Dr Lind", 1100, { outside: false, by: "you", topic: "Health" }),
        ];
        expect([typed.sensitive, floor.sensitive]).toEqual([true, true]);
        await notes.remove({ ids: [typed.id, floor.id] }, 2000);
        const [one, two] = [await notes.restore(typed.id, { text: "Gate code is 4417" }, 2100), await notes.restore(floor.id, { text: "Appointment" }, 2100)];
        expect(one.outcome === "done" ? one.note.sensitive : undefined).toBe(true);
        // The kept mark counts although the new words say nothing of health.
        expect(two.outcome === "done" ? two.note.sensitive : undefined).toBe(true);
      });
    });
  });

  describe(`${name}: a source nothing cites any more`, () => {
    it("goes when the last note citing it is gone for good, once no put-back can need it, and not before", async () => {
      await withStore(async ({ notes, sources }) => {
        const [kept, entry] = [
          await notes.add("Ana moved", 1000, { outside: false }),
          await notes.add("Gate code is 4417", 1100, { outside: false, by: "you" }),
        ];
        const [conversation, own] = [cites(kept)[0] as string, cites(entry)[0] as string];
        await notes.remove({ ids: [entry.id] }, 2000);
        // Within the ten minutes the fact can come back, and it cites its source again.
        expect(await sources.get(own)).toBeDefined();
        await notes.add("Later", 2000 + 10 * A_MINUTE + 1, { outside: false });
        expect(await sources.get(own)).toBeUndefined();
        expect(sources.swept()).toEqual([own]);
        expect(sources.swept()).toEqual([]);
        expect(await sources.get(conversation)).toBeDefined();
        expect(await notes.restore(entry.id, { text: "Gate code is 4417" }, 2000 + 10 * A_MINUTE + 2)).toEqual({ outcome: "gone" });
      });
    });

    it("goes at once when its notes are removed for good, unless another note cites it, and leaves a source nobody has cited yet", async () => {
      await withStore(async ({ notes, sources }) => {
        const waiting = await sources.sourceFor({ kind: "document", key: "d-9" }, 500);
        const imported = await notes.importLines("batch-1", "chatgpt", ["Vegetarian", "Shoe size 42"], 1000);
        const lines = imported.outcome === "done" ? imported.notes : [];
        const batchSource = cites(lines[0] as Note)[0] as string;
        await notes.edit((lines[0] as Note).id, 1, { sources: [{ source: batchSource }] }, 1100, "you");
        await notes.remove({ batch: "batch-1" }, 2000);
        expect(await sources.get(batchSource)).toBeUndefined();
        expect(sources.swept()).toEqual([batchSource]);
        expect(await sources.get(waiting.source)).toBeDefined();
      });
    });
  });

  describe(`${name}: forgetting everything from a source`, () => {
    it("removes the facts that rest on the source alone, trims the others, removes the source, and puts nothing back", async () => {
      await withStore(async ({ notes, sources }) => {
        const entry = await notes.add("Gate code is 4417", 1000, { outside: false, by: "you" });
        const [only, shared, other] = [
          await notes.add("From the entry only", 1100, { outside: false, sourceOrigin: { kind: "document", key: "d-1" } }),
          await notes.add("Cites two", 1200, { outside: false, sourceOrigin: { kind: "document", key: "d-1" } }),
          await notes.add("Cites the entry", 1300, { outside: false, sourceOrigin: { kind: "document", key: "d-2" } }),
        ];
        const document = cites(only)[0] as string;
        await notes.edit(shared.id, 1, { sources: [{ source: cites(entry)[0] as string }] }, 1400, "sylo");
        // The count the person was shown: a different one forgets nothing.
        expect(await sources.forgetFacts(document, 1900, 1)).toEqual({ outcome: "changed", facts: 2 });
        expect(await sources.get(document)).toBeDefined();
        expect(await notes.count()).toBe(4);
        const done = await sources.forgetFacts(document, 2000, 2);
        expect(done).toEqual({ outcome: "done", removed: [only.id], trimmed: [shared.id] });
        expect(await sources.get(document)).toBeUndefined();
        expect(cites(await listed(notes, shared.id))).toEqual([cites(entry)[0]]);
        // A trimmed ref is a write to the fact (rule 367): its version is one more, and `by` and `changed` stay as they were.
        expect(await listed(notes, shared.id)).toMatchObject({ version: 3, by: "sylo", at: 1200 });
        expect(await listed(notes, other.id)).toEqual(other);
        expect(await notes.count()).toBe(3);
        expect(await notes.restore(only.id, { text: "From the entry only" }, 2100)).toEqual({ outcome: "gone" });
        expect(await sources.forgetFacts(document, 2200)).toEqual({ outcome: "gone" });
        expect(await sources.facts([cites(entry)[0] as string])).toEqual(new Map([[cites(entry)[0] as string, 2]]));
      });
    });

    it("cuts the facts it removes from the pages that cited them, and leaves a page its other facts", async () => {
      await withStore(async ({ notes, pages, sources }) => {
        const ana = { name: "Ana Lima", kind: "person" } as const;
        const lost = await notes.add("Ana is a product designer", 1000, { outside: false, about: [ana], sourceOrigin: { kind: "document", key: "d-1" } });
        await notes.add("Ana lives in Porto", 1100, { outside: false, about: [ana], sourceOrigin: { kind: "document", key: "d-2" } });
        const written = await pages.write(
          { subject: ana },
          "Ana is a product designer.[^n1]\n\nShe lives in Porto.[^n2]",
          0,
          { outside: false, by: "sylo" },
          2000,
        );
        const page = written.outcome === "done" ? written.page : undefined;
        expect(page?.article).toContain("[^n1]");
        const done = await sources.forgetFacts(cites(lost)[0] as string, 3000);
        expect(done).toEqual({ outcome: "done", removed: [lost.id], trimmed: [] });
        const after = await pages.get({ id: page?.id as string });
        expect(after?.article).not.toContain("designer");
        expect(after?.article).not.toContain("[^n1]");
        expect(after?.article).toContain("Porto");
        expect(after?.version).toBeGreaterThan(page?.version ?? 0);
      });
    });

    it("makes a fact removed less than ten minutes ago that cited only that source impossible to put back", async () => {
      await withStore(async ({ notes, sources }) => {
        const kept = await notes.add("Cited by one source", 1000, { outside: false, sourceOrigin: { kind: "document", key: "d-1" } });
        await notes.remove({ ids: [kept.id] }, 1500);
        expect((await sources.forgetFacts(cites(kept)[0] as string, 1600)).outcome).toBe("done");
        expect(await notes.restore(kept.id, { text: "Cited by one source" }, 1700)).toEqual({ outcome: "gone" });
      });
    });
  });

  describe(`${name}: what each import has read`, () => {
    const lines = (...numbers: number[]): { at: number; t: string }[] => numbers.map((number) => ({ at: 1000 + number, t: `line ${number}` }));
    const origin = (batch: string): SourceOrigin => ({ kind: "import", batch, from: "chatgpt" });

    it("finds the lines another import read by their digests, with the earliest time, never counts a source's own, and keeps a source's skipped lines as numbers", async () => {
      await withStore(async ({ sources }) => {
        const [one, two, three] = [
          await sources.sourceFor(origin("a"), 1000),
          await sources.sourceFor(origin("b"), 500),
          await sources.sourceFor(origin("c"), 2000),
        ];
        sources.read.add(one.source, 0, await digestsOf(lines(1, 2, 3)));
        sources.read.add(two.source, 0, await digestsOf(lines(3, 9)));
        const body = await digestsOf(lines(0, 1, 2, 3, 4, 3));
        // Lines 1 to 3 (the second 3 too) are known; the earliest of the sources that read them was made at 500. Each source says which of them it held.
        const byId = (...each: { source: string; ranges: { start: number; count: number }[] }[]) => each.sort((a, b) => (a.source < b.source ? -1 : 1));
        expect(sources.read.known(three.source, body)).toEqual({
          ranges: [
            { start: 1, count: 3 },
            { start: 5, count: 1 },
          ],
          known: 4,
          at: 500,
          from: byId(
            {
              source: one.source,
              ranges: [
                { start: 1, count: 3 },
                { start: 5, count: 1 },
              ],
            },
            {
              source: two.source,
              ranges: [
                { start: 3, count: 1 },
                { start: 5, count: 1 },
              ],
            },
          ),
        });
        expect(sources.read.known(one.source, body)).toEqual({
          ranges: [
            { start: 3, count: 1 },
            { start: 5, count: 1 },
          ],
          known: 2,
          at: 500,
          from: [
            {
              source: two.source,
              ranges: [
                { start: 3, count: 1 },
                { start: 5, count: 1 },
              ],
            },
          ],
        });
        // A row added again under the same number is replaced, not added.
        sources.read.add(one.source, 0, await digestsOf(lines(1, 2, 3)));
        expect(sources.read.known(three.source, await digestsOf(lines(1)))).toEqual({
          ranges: [{ start: 0, count: 1 }],
          known: 1,
          at: 1000,
          from: [{ source: one.source, ranges: [{ start: 0, count: 1 }] }],
        });
        expect(sources.read.known(three.source, await digestsOf([]))).toEqual({ ranges: [], known: 0, at: undefined, from: [] });
        sources.read.keep(three.source, [
          { start: 1, count: 3 },
          { start: 5, count: 1 },
        ]);
        sources.read.keep(three.source, [{ start: 2, count: 2 }]);
        expect(sources.read.ranges(three.source)).toEqual([{ start: 2, count: 2 }]);
      });
    });

    it("lets what a source read go with forget and forgetFacts of it, and keeps it when only its words are deleted", async () => {
      await withStore(async ({ sources }) => {
        const body = await digestsOf(lines(1, 2, 3));
        const [forgot, forgotFacts, deleted] = await Promise.all(["a", "b", "c"].map(async (batch) => (await sources.sourceFor(origin(batch), 1000)).source));
        for (const [number, source] of [forgot, forgotFacts, deleted].entries()) {
          await sources.amend(source as string, { hasBody: true });
          sources.read.add(source as string, 0, await digestsOf(lines(number + 1)));
          sources.read.keep(source as string, [{ start: number, count: 1 }]);
        }
        expect(sources.read.known("someone-else", body).known).toBe(3);
        await sources.forget(forgot as string, 2000);
        expect(sources.read.ranges(forgot as string)).toEqual([]);
        expect(sources.read.known("someone-else", body).known).toBe(2);
        await sources.forgetFacts(forgotFacts as string, 2000);
        expect(sources.read.known("someone-else", body).known).toBe(1);
        // The words go and the facts stay, so the line stays read; the lines it skipped, which nothing resumes now, are dropped.
        expect((await sources.deleteWords(deleted as string, 2000)).outcome).toBe("done");
        expect(sources.read.known("someone-else", body)).toMatchObject({ known: 1, at: 1000 });
        expect(sources.read.ranges(deleted as string)).toEqual([]);
      });
    });
  });

  describe(`${name}: a forgotten import`, () => {
    const lines = (...numbers: number[]): { at: number; t: string }[] => numbers.map((number) => ({ at: 1000 + number, t: `line ${number}` }));
    const upTo = (last: number, first = 1): number[] => Array.from({ length: last - first + 1 }, (_, n) => first + n);
    const origin = (batch: string): SourceOrigin => ({ kind: "import", batch, from: "chatgpt" });
    /** The reading of a deep import that ended: `known` lines were an earlier import's, `gone` of them rest on imports since forgotten. */
    const reading = (known = 0, gone = 0): SourceExtraction => ({
      state: "done",
      chunks: 3,
      done: 3,
      facts: 2,
      same: 0,
      leftOut: 0,
      dropped: 0,
      skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
      history: {
        phase: "done",
        from: "2024-03-01",
        to: "2024-09-30",
        messages: 20,
        read: 20,
        ...(known === 0 ? {} : { known, knownAt: 1000 }),
        ...(gone === 0 ? {} : { knownGone: gone }),
      },
    });
    /** The status the edge's status desk stores with such a reading: the store keeps a reading only with it. */
    const endedStatus: SourceStatus = {
      phase: "brought",
      title: "Imported your ChatGPT history",
      line: "2 new facts",
      counts: { facts: 2 },
      reading: { began: 500, ended: 900 },
    };
    /** An import begins over `body`: what the read ledger finds known is kept as it keeps it, and the lines it reads itself are added. */
    async function begin(sources: SourceStore, batch: string, at: number, body: number[], read: number[]): Promise<string> {
      const source = (await sources.sourceFor(origin(batch), at)).source;
      const found = sources.read.known(source, await digestsOf(lines(...body)));
      sources.read.keep(source, found.ranges, found.from);
      if (read.length > 0) {
        sources.read.add(source, 0, await digestsOf(lines(...read)));
      }
      await sources.amend(source, { hasBody: true, extraction: reading(found.known), status: endedStatus });
      return source;
    }
    it("E3: keeps an import's reading only with the status that tells it, and keeps both", async () => {
      await withStore(async ({ sources }) => {
        const x = (await sources.sourceFor(origin("x"), 1000)).source;
        await expect(sources.amend(x, { hasBody: true, extraction: reading(0) })).rejects.toThrow("an import's reading is kept with its status");
        expect((await sources.get(x))?.extraction).toBeUndefined();
        await sources.amend(x, { hasBody: true, extraction: reading(0), status: endedStatus });
        expect(await sources.get(x)).toMatchObject({ extraction: reading(0), status: endedStatus });
        // a status alone (a settling) is kept as well, and the reading with it
        const settled: SourceStatus = { ...endedStatus, line: "1 new fact", counts: { facts: 1 } };
        await sources.amend(x, { status: settled });
        expect(await sources.get(x)).toMatchObject({ extraction: reading(0), status: settled });
      });
    });

    const knownGone = async (sources: SourceStore, source: string): Promise<number | undefined> => (await sources.get(source))?.extraction?.history?.knownGone;

    it("G8: keeps an import whose facts are forgotten as a tombstone with its numbers and nothing else: no body, no ledger rows, no quote, no fact", async () => {
      await withStore(async ({ notes, sources }) => {
        const imported = await notes.importLines("batch-x", "chatgpt", ["Vegetarian", "Shoe size 42"], 1000);
        const made = imported.outcome === "done" ? imported.notes : [];
        const x = cites(made[0] as Note)[0] as string;
        await sources.amend(x, { anchor: { seq: 3 }, hasBody: true, extraction: reading(4), status: endedStatus });
        sources.bodies.keep(x, "the words that were pasted", 1000);
        sources.read.add(x, 0, await digestsOf(lines(1, 2)));
        sources.read.keep(x, [{ start: 0, count: 2 }], []);
        const before = await sources.get(x);
        const done = await sources.forgetFacts(x, 2000);
        expect(done).toEqual({ outcome: "done", removed: made.map((note) => note.id), trimmed: [] });
        // Numbers only: what it was (a kind, an origin, a day, a batch, the message it came in, its reading) and when it was forgotten.
        expect(await sources.get(x)).toEqual({
          source: x,
          kind: "import",
          at: 1000,
          version: (before?.version ?? 0) + 1,
          state: "forgotten",
          deletedAt: 2000,
          anchor: { seq: 3 },
          from: "chatgpt",
          batch: "batch-x",
          extraction: reading(4),
          // and the status the tombstone carries, made in the step that forgot: the fixed words and the span of its reading, no count
          status: {
            phase: "forgotten",
            title: "Imported your ChatGPT history",
            line: "Forgotten. Nothing from it is kept.",
            later: "Forgotten later",
            quiet: true,
            reading: { began: 500, ended: 900 },
          },
        });
        expect(sources.bodies.has(x)).toBe(false);
        expect(sources.read.ranges(x)).toEqual([]);
        expect(sources.read.known("someone-else", await digestsOf(lines(1, 2)))).toMatchObject({ known: 0, from: [] });
        expect(await sources.facts([x])).toEqual(new Map());
        // It is listed, as a source that was forgotten, and holds no place: nothing counts it for the room.
        expect((await sources.list({ limit: 10 })).map((each) => [each.source, each.state])).toEqual([[x, "forgotten"]]);
        expect(await sources.count()).toBe(0);
        // Forgotten again, nothing is left to forget; its words, deleted again, are as they were.
        expect(await sources.forgetFacts(x, 2100)).toEqual({ outcome: "gone" });
        expect(await sources.forget(x, 2100)).toMatchObject({ outcome: "done", source: { state: "forgotten", deletedAt: 2000 } });
        expect(await sources.deleteWords(x, 2200)).toEqual({ outcome: "gone" });
        // It is not the source of its batch any more: a late write of the batch makes a new source and cites nothing forgotten.
        const late = await notes.importLines("batch-x", "chatgpt", ["Late line"], 3000);
        const lateSource = late.outcome === "done" ? cites(late.notes[0] as Note)[0] : undefined;
        expect(lateSource).toBeDefined();
        expect(lateSource).not.toBe(x);
        expect(await sources.count()).toBe(1);
        expect((await sources.get(x))?.state).toBe("forgotten");
      });
    });

    it("G8: is never swept, never pruned for room, and goes with the thread it came in", async () => {
      await withStore(async ({ notes, sources, transcript }) => {
        const imported = await notes.importLines("batch-x", "chatgpt", ["Vegetarian"], 50);
        const x = cites((imported.outcome === "done" ? imported.notes : [])[0] as Note)[0] as string;
        await sources.amend(x, { anchor: { thread: "side-1", seq: 1 } });
        await sources.forgetFacts(x, 60);
        // A recitation that leaves the source as a shared one does not take it.
        expect(await sources.recite({ sources: [], refs: [], shared: [x] }, 70)).toEqual({ notes: 0, sources: 0, removed: 0 });
        // The oldest source nobody cites goes to make room: never the tombstone, which is older than all.
        const filler = Array.from({ length: MAX_SOURCES - 1 }, (_, n) => ({
          source: `filler${String(n).padStart(16, "0")}`,
          kind: "document",
          at: 100 + n,
          version: 1,
          state: "kept" as const,
        }));
        expect(await sources.adopt(filler)).toBe(MAX_SOURCES - 1);
        await notes.add("Uses the last place", 5000, { outside: false, by: "you" });
        await notes.add("Takes the place of the oldest uncited", 5100, { outside: false, by: "you" });
        expect(sources.pruned()).toBe(1);
        expect(await sources.get(filler[0]?.source as string)).toBeUndefined();
        expect((await sources.get(x))?.state).toBe("forgotten");
        // The thread it came in is erased: it goes for good with it, and is told as a source that went.
        await transcript.admit({ from: "person", text: "Pasted 1 line from ChatGPT", clientMessageId: "c-9", thread: "side-1" }, 6000);
        sources.swept();
        await transcript.erase("side-1", 7000);
        expect(await sources.get(x)).toBeUndefined();
        expect(sources.swept()).toEqual([x]);
      });
    }, 120_000);

    it("G9: gives a repeat and an overlap the lines that rested on it, and not those another kept import also held", async () => {
      await withStore(async ({ sources }) => {
        const body = upTo(20);
        const x = await begin(sources, "x", 1000, body, body);
        // The repeat read none of its lines, they were all known; the overlap shares 15 with the first and read eight others.
        const repeat = await begin(sources, "r", 2000, body, []);
        const overlap = await begin(sources, "y", 3000, [...upTo(20, 6), ...upTo(108, 101)], upTo(108, 101));
        expect([await knownGone(sources, repeat), await knownGone(sources, overlap)]).toEqual([undefined, undefined]);
        const done = await sources.forgetFacts(x, 4000);
        expect(done).toMatchObject({ outcome: "done" });
        expect(done.outcome === "done" ? [...(done.moved ?? [])].sort() : []).toEqual([repeat, overlap].sort());
        expect(await knownGone(sources, repeat)).toBe(20);
        expect(await knownGone(sources, overlap)).toBe(15);
        // The reading says so with its version moved, so every device is told.
        expect(await sources.get(repeat)).toMatchObject({ version: 3, extraction: reading(20, 20) });
        // A new reading of the source (the replay saves its cursor) keeps what the store wrote.
        await sources.amend(repeat, { extraction: reading(20), status: endedStatus });
        expect(await knownGone(sources, repeat)).toBe(20);
        // The overlap is not the repeat's concern: forgetting it moves nobody, and the repeat's rows do not rest on it.
        expect(await sources.forgetFacts(overlap, 5000)).toEqual({ outcome: "done", removed: [], trimmed: [] });
        expect(await knownGone(sources, repeat)).toBe(20);
      });
    });

    it("G9: a line another kept import also held is not gone; it is when that one is forgotten too", async () => {
      await withStore(async ({ sources }) => {
        const body = upTo(20);
        const x = await begin(sources, "x", 1000, body, body);
        // Another import read the first five lines too, for itself.
        const z = (await sources.sourceFor(origin("z"), 1500)).source;
        sources.read.add(z, 0, await digestsOf(lines(...upTo(5))));
        const repeat = await begin(sources, "r", 2000, body, []);
        const first = await sources.forgetFacts(x, 3000);
        expect(first.outcome === "done" ? first.moved : undefined).toEqual([repeat]);
        expect(await knownGone(sources, repeat)).toBe(15);
        const second = await sources.forgetFacts(z, 4000);
        expect(second.outcome === "done" ? second.moved : undefined).toEqual([repeat]);
        expect(await knownGone(sources, repeat)).toBe(20);
      });
    });

    it("G9: an import begun before the ledger kept which import held a line never claims a forgotten one", async () => {
      await withStore(async ({ sources }) => {
        const body = upTo(20);
        const x = await begin(sources, "x", 1000, body, body);
        const old = (await sources.sourceFor(origin("old"), 2000)).source;
        sources.read.keep(old, [{ start: 0, count: 20 }]);
        await sources.amend(old, { extraction: reading(20), status: endedStatus });
        const done = await sources.forgetFacts(x, 3000);
        expect(done).toEqual({ outcome: "done", removed: [], trimmed: [] });
        expect(await knownGone(sources, old)).toBeUndefined();
      });
    });
  });

  describe(`${name}: erasing a side thread`, () => {
    it("turns the thread's sources deleted and strips the quote from every ref to them, in the step that erases it, and leaves the facts", async () => {
      await withStore(async ({ notes, sources, transcript }) => {
        const words = "cn-src-77a1 harbour";
        const main = await transcript.admit({ from: "person", text: "Main message", clientMessageId: "c-1" }, 1000);
        const side = await transcript.admit({ from: "person", text: words, clientMessageId: "c-2", thread: "side-1" }, 1100);
        const [inMain, inSide, twice] = [
          await notes.add("From the main thread", 2000, { outside: false, seq: main.message.seq, quote: "Main message" }),
          await notes.add("From the side thread", 2100, { outside: false, seq: side.message.seq, quote: words }),
          await notes.add("Also from the side thread", 2200, { outside: false, seq: side.message.seq, quote: words }),
        ];
        const erased = await transcript.erase("side-1", 3000);
        expect(erased.created).toBe(true);
        expect(erased.sources).toEqual([cites(inSide)[0]]);
        expect(erased.notesChanged).toBe(true);
        expect(await sources.get(cites(inSide)[0] as string)).toMatchObject({
          state: "deleted",
          deletedAt: 3000,
          version: 2,
          kind: "message",
          anchor: { thread: "side-1" },
        });
        expect(await sources.get(cites(inMain)[0] as string)).toMatchObject({ state: "kept", version: 1 });
        const [mainNote, sideNote, twiceNote] = await Promise.all([inMain, inSide, twice].map((note) => listed(notes, note.id)));
        expect(mainNote).toEqual(inMain);
        expect(sideNote?.sources).toEqual([{ source: cites(inSide)[0] }]);
        expect(twiceNote?.sources).toEqual([{ source: cites(twice)[0] }]);
        // The strip is a write as a correction is (rule 369): one version on, `by` and `changed` as they were.
        expect(sideNote).toMatchObject({ text: "From the side thread", version: 2, by: "sylo" });
        expect(sideNote?.changed).toBe(inSide.changed);
        expect(await sources.facts([cites(inSide)[0] as string])).toEqual(new Map([[cites(inSide)[0] as string, 2]]));
        // Erased again, nothing more changes.
        const again = await transcript.erase("side-1", 4000);
        expect(again.created).toBe(false);
        expect(await listed(notes, inSide.id)).toEqual(sideNote);
      });
    });
  });

  describe(`${name}: the recitation`, () => {
    it("moves notes off the shared conversation source to a message and a source of their own, removes the shared one, and does nothing twice", async () => {
      await withStore(async ({ notes, sources }) => {
        const [one, two, three] = [
          await notes.add("Ana moved", 1000, { outside: false }),
          await notes.add("Rex is a dog", 1100, { outside: false }),
          await notes.add("Likes tea", 1200, { outside: false }),
        ];
        const shared = cites(one)[0] as string;
        expect(cites(two)).toEqual([shared]);
        const ids = (() => {
          let next = 0;
          return () => {
            next += 1;
            return `recited${String(next).padStart(15, "0")}`;
          };
        })();
        const into = (note: Note, origin: SourceOrigin) => ({ id: note.id, at: note.at, sources: note.sources ?? [], legacy: [shared], into: origin });
        const plan = planRecitation(
          [
            into(one, { kind: "message", thread: "main", seq: 4, sent: 900 }),
            into(two, { kind: "message", thread: "main", seq: 4, sent: 900 }),
            into(three, { kind: "conversation", key: "note_3_a", thread: "main" }),
          ],
          ids,
          await sources.list({ limit: 100 }),
        );
        const done = await sources.recite(plan, 5000);
        expect(done).toEqual({ notes: 3, sources: 2, removed: 1 });
        expect(cites(await listed(notes, one.id))).toEqual(cites(await listed(notes, two.id)));
        expect(cites(await listed(notes, one.id))).not.toEqual(cites(await listed(notes, three.id)));
        expect(await sources.get(shared)).toBeUndefined();
        expect(await sources.get(cites(await listed(notes, one.id))[0] as string)).toMatchObject({
          kind: "message",
          at: 900,
          anchor: { thread: "main", seq: 4 },
        });
        expect(await sources.count()).toBe(2);
        // The same plan again finds the sources by their origin and removes nothing more.
        const again = planRecitation(
          [into(await listed(notes, one.id), { kind: "message", thread: "main", seq: 4, sent: 900 })],
          ids,
          await sources.list({ limit: 100 }),
        );
        expect(again.sources).toEqual([]);
      });
    });
  });

  describe(`${name}: a page's importance`, () => {
    const ana = { name: "Ana Lima", kind: "person" } as const;
    const lead = "Ana is a product designer.[^n1] She lives in Porto.[^n2]";

    it("works out from the facts the page cites and the number of them, and 50 for a page that cites none, until the person sets it", async () => {
      await withStore(async ({ notes, pages }) => {
        await notes.add("Ana is a product designer", 1000, { outside: false, about: [ana], importance: 0.8 });
        await notes.add("Ana moved to Porto in 2024", 1100, { outside: false, about: [ana], importance: 0.4 });
        const written = await pages.write({ subject: ana }, lead, 0, { outside: false, by: "sylo" }, 2000);
        const page = written.outcome === "done" ? written.page : undefined;
        expect(page).toMatchObject({ importance: 81 });
        expect(page).not.toHaveProperty("importanceBy");
        expect((await pages.get({ id: page?.id as string }))?.importance).toBe(81);
        expect((await pages.list({ limit: 10 }))[0]?.importance).toBe(81);
        // The facts moving moves the page; a faded fact counts for nothing, and a fact without a weight counts as half.
        await notes.edit(1, 1, { importance: 1 }, 3000, "you");
        expect((await pages.get({ id: page?.id as string }))?.importance).toBe(100);
        await notes.edit(1, 2, { faded: true }, 3500, "you");
        expect((await pages.get({ id: page?.id as string }))?.importance).toBe(40);
        await notes.add("Rex is a dog", 3800, { outside: false, about: [{ name: "Rex", kind: "pet" }] });
        const bare = await pages.write({ subject: { name: "Rex", kind: "pet" } }, "Rex is a dog.", 0, { outside: false, by: "you" }, 4000);
        expect(bare.outcome === "done" ? bare.page.importance : undefined).toBe(50);
      });
    });

    it("keeps the person's setting with the page, one version on and its author and time as they were, and stops deriving", async () => {
      await withStore(async ({ notes, pages }) => {
        await notes.add("Ana is a product designer", 1000, { outside: false, about: [ana], importance: 0.8 });
        await notes.add("Ana moved to Porto in 2024", 1100, { outside: false, about: [ana] });
        const written = await pages.write({ subject: ana }, lead, 0, { outside: false, by: "sylo" }, 2000);
        const page = written.outcome === "done" ? written.page : undefined;
        const id = page?.id as string;
        expect(await pages.setImportance(id, 7, 30)).toMatchObject({ outcome: "changed", page: { version: 1, importance: 81 } });
        const set = await pages.setImportance(id, 1, 30);
        expect(set).toEqual({ outcome: "done", page: { ...page, version: 2, importance: 30, importanceBy: "you" } });
        await notes.edit(1, 1, { importance: 1 }, 4000, "you");
        expect(await pages.get({ id })).toMatchObject({ importance: 30, importanceBy: "you", version: 2, by: "sylo", article: lead });
        // Setting the value it shows still makes the setting and a version.
        expect(await pages.setImportance(id, 2, 30)).toMatchObject({ outcome: "done", page: { version: 3, at: 2000 } });
        expect(await pages.setImportance("AAECAwQFBgcICQoLDA0ODw", 1, 10)).toEqual({ outcome: "gone" });
        // A write after it keeps the setting.
        const edited = await pages.write({ id }, `${lead} She likes tea.[^n1]`, 3, { outside: false, by: "you" }, 7000);
        expect(edited).toMatchObject({ outcome: "done", page: { importance: 30, importanceBy: "you", version: 4 } });
      });
    });
  });
}

/** What the backfill tests need of a store: the store, a way to make its notes as they were before sources, and a way to make a write fail. */
export interface LegacyWorld {
  readonly store: Store;
  /** Makes every kept note as one written before sources: no refs, no weights, and no source kept anywhere. Returns the store to go on with. */
  unsource(): Promise<Store>;
  /** Makes the next write to this note fail, as a crash in the middle of a backfill does; the returned function mends it. */
  failOn(id: number): () => void;
}

export type WithLegacy = (use: (world: LegacyWorld) => Promise<void>) => Promise<void>;

/** The notes of a store as the tests below write them: seven facts from five places. */
export async function legacyNotes({ store }: LegacyWorld): Promise<void> {
  const { notes, transcript } = store;
  const main = await transcript.admit({ from: "person", text: "Main message", clientMessageId: "c-1" }, 1000);
  const side = await transcript.admit({ from: "person", text: "Side message", clientMessageId: "c-2", thread: "side-1" }, 1100);
  await notes.add("Gate code is 4417", 2000, { outside: false, by: "you" });
  await notes.add("Ana moved to Lisbon", 2100, { outside: false });
  await notes.add("Rex is a dog", 2200, { outside: false });
  await notes.importLines("batch-1", "chatgpt", ["Vegetarian", "Shoe size 42"], 2300);
  await notes.add("From the main thread", 2400, { outside: false, seq: main.message.seq });
  await notes.add("From the side thread", 2500, { outside: false, seq: side.message.seq });
}

export function describeBackfillContract(name: string, withLegacy: WithLegacy): void {
  describe(`${name}: giving notes written before sources theirs`, () => {
    it("makes one source for each place a note came from and gives every note its ref and weights, once", async () => {
      await withLegacy(async (world) => {
        await legacyNotes(world);
        const { notes, sources, transcript } = await world.unsource();
        expect(await sources.count()).toBe(0);
        expect((await notes.list({ limit: 100 })).every((note) => note.sources === undefined)).toBe(true);
        const done = await sources.backfill(9000);
        // A fact of your own, the one conversation, the one import, and a message in each thread.
        expect(done).toEqual({ notes: 7, sources: 5 });
        const kept = new Map((await notes.list({ limit: 100 })).map((note) => [note.id, note]));
        expect([...kept.values()].every((note) => cites(note).length === 1)).toBe(true);
        expect([...kept.values()].map((note) => [note.importance, note.confidence])).toEqual(
          [...kept.values()].map((note) => [0.5, note.by === "you" ? 1 : 0.7]),
        );
        const [you, ana, rex, vegetarian, shoe, inMain, inSide] = [1, 2, 3, 4, 5, 6, 7].map((id) => kept.get(id) as Note) as [
          Note,
          Note,
          Note,
          Note,
          Note,
          Note,
          Note,
        ];
        expect(cites(ana)).toEqual(cites(rex));
        expect(cites(vegetarian)).toEqual(cites(shoe));
        expect((await Promise.all([you, ana, vegetarian].map((note) => sources.get(cites(note)[0] as string)))).map((source) => source?.kind)).toEqual([
          "entry",
          "conversation",
          "import",
        ]);
        expect(await sources.get(cites(inMain)[0] as string)).toMatchObject({ kind: "message", anchor: { seq: 1 }, state: "kept" });
        expect(await sources.get(cites(inSide)[0] as string)).toMatchObject({ kind: "message", anchor: { thread: "side-1", seq: 2 } });
        expect(await sources.get(cites(vegetarian)[0] as string)).toMatchObject({ batch: "batch-1", from: "chatgpt" });
        // The thread in the anchor is the thread the transcript puts the message in, so erasing it reaches the fact.
        const erased = await transcript.erase("side-1", 9500);
        expect(erased.sources).toEqual([cites(inSide)[0]]);
        // Run again, nothing is made twice.
        const before = await notes.list({ limit: 100 });
        expect(await sources.backfill(9600)).toEqual({ notes: 0, sources: 0 });
        expect(await sources.count()).toBe(5);
        expect(await notes.list({ limit: 100 })).toEqual(before);
      });
    });

    it("runs the sensitivity floor on a note kept before it, and leaves an ordinary note unmarked", async () => {
      await withLegacy(async (world) => {
        await legacyNotes(world);
        await world.store.notes.add("Takes metformin for diabetes", 2600, { outside: false, about: [{ name: "Ana", kind: "person" }] });
        // A page written before the mark existed cites it, and the mark takes it from the page.
        const made = await world.store.pages.write(
          { subject: { name: "Ana", kind: "person" } },
          "Ana plays the cello.[^n8] Ana takes metformin.[^n8]",
          0,
          { outside: false, by: "you" },
          2700,
        );
        const page = (made as { readonly page: { readonly id: string } }).page;
        const { notes, sources, pages } = await world.unsource();
        expect(await pages.get({ id: page.id })).toMatchObject({ version: 1 });
        expect((await notes.list({ limit: 100 })).some((note) => note.sensitive === true)).toBe(false);
        await sources.backfill(9000);
        const kept = await notes.list({ limit: 100 });
        expect(kept.filter((note) => note.sensitive === true).map((note) => note.id)).toEqual([8]);
        expect(kept.filter((note) => note.sensitive !== true)).toHaveLength(7);
        expect(await pages.get({ id: page.id })).toBeUndefined();
        // Idempotent: a second run changes nothing, and the mark stays.
        expect(await sources.backfill(9600)).toEqual({ notes: 0, sources: 0 });
        expect(await notes.list({ limit: 100 })).toEqual(kept);
      });
    });

    it("leaves a note the person took the mark off unmarked when the backfill reads it", async () => {
      await withLegacy(async (world) => {
        const metformin = await world.store.notes.add("Takes metformin for diabetes", 2600, { outside: false, about: [{ name: "Ana", kind: "person" }] });
        const { notes, sources } = await world.unsource();
        const edited = await notes.edit(metformin.id, metformin.version, { text: "Takes metformin daily", sensitive: false }, 2800, "you");
        expect(edited.outcome === "done" ? edited.note.sensitive : "gone").toBeUndefined();
        await sources.backfill(9000);
        const kept = (await notes.list({ limit: 100 })).find((note) => note.id === metformin.id);
        expect(kept?.sensitive).toBeUndefined();
        expect(kept?.sources).toHaveLength(1);
      });
    });

    it("loses nothing to a crash between its chunks: the chunk that failed is whole undone, and the next run does the rest without making a source twice", async () => {
      await withLegacy(async (world) => {
        await legacyNotes(world);
        const { notes, sources } = await world.unsource();
        const mend = world.failOn(3);
        await expect(sources.backfill(9000, 2)).rejects.toThrow();
        const half = await notes.list({ limit: 100 });
        expect(half.filter((note) => cites(note).length > 0).map((note) => note.id)).toEqual([2, 1]);
        // Only the first chunk's sources exist: the failed chunk made none that stayed.
        expect(await sources.count()).toBe(2);
        mend();
        expect(await sources.backfill(9100, 2)).toEqual({ notes: 5, sources: 3 });
        expect(await sources.count()).toBe(5);
        const all = await notes.list({ limit: 100 });
        expect(all.every((note) => cites(note).length === 1)).toBe(true);
        expect(new Set(all.flatMap(cites)).size).toBe(5);
        expect(all.every((note) => note.importance === 0.5)).toBe(true);
      });
    });
  });
}
