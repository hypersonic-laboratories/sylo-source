// The turns a note the person removed was said in (`RemovedNotes`), in workerd over a plaintext store: which messages a read of their history leaves out (the
// person's message and your Sylo's replies to it in its thread, up to their next one there), a reply written after the removal, a put-back, a record of the wrong
// shape, and the two ways a note is removed on their word: `sylo note remove` in their own turn, and a removal in the app. The reads themselves (the chat search,
// the sweep, the Journal) are tested beside them: memory-index-desk.test.ts, sweep-desk.test.ts and journal-reads.test.ts.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { NotesDesk, type NotesHost } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { MAX_REMOVED_NOTES, REMOVED_NOTES_KEY, RemovedNotes, Unsaid } from "./removed-notes.ts";
import { syloStub } from "./sylo.ts";
import { keptByKeeper } from "./test-kept.ts";

const AT = Date.UTC(2026, 10, 10, 9, 0, 0);

interface Rig {
  readonly store: PlainStore;
  readonly removed: RemovedNotes;
  readonly desk: NotesDesk;
  readonly sent: ServerFrame[];
  readonly failed: unknown[];
  readonly say: (text: string, thread?: string) => Promise<number>;
  readonly reply: (text: string, thread?: string) => Promise<number>;
}

async function withRig(name: string, run: (rig: Rig) => Promise<void>): Promise<void> {
  await runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const removed = new RemovedNotes({ checkpoints: store.checkpoints, transcript: store.transcript });
    const sent: ServerFrame[] = [];
    const failed: unknown[] = [];
    const host: NotesHost = {
      storage: state.storage,
      notes: store.notes,
      keeping: async () => ({ state: "default" }),
      now: () => AT,
      ready: () => true,
      broadcast: (frame) => sent.push(frame),
      sendTo: (_socket, frame) => sent.push(frame),
      rekey: () => undefined,
      serialize: (task) => task(),
      changed: () => undefined,
      failed: (error) => failed.push(error),
      sourceKept: (source) => store.sources.get(source),
      unsay: (notes, at) => removed.removed(notes, at),
      putBack: (id) => removed.putBack(id),
    };
    let count = 0;
    await run({
      store,
      removed,
      desk: keptByKeeper(new NotesDesk(host)),
      sent,
      failed,
      say: async (text, thread) => {
        count += 1;
        const stored = await store.transcript.admit(
          { from: "person", text, clientMessageId: `c-${count}`, ...(thread === undefined ? {} : { thread }) },
          AT + count,
        );
        return stored.message.seq;
      },
      reply: async (text, thread) => {
        count += 1;
        const stored = await store.transcript.commit({ from: "sylo", text, messageId: `m-${count}`, ...(thread === undefined ? {} : { thread }) }, AT + count);
        return stored.message.seq;
      },
    });
  });
}

/** The seqs of `among` a read of their history leaves out now. */
async function leftOut(removed: RemovedNotes, among: readonly number[]): Promise<number[]> {
  const unsaid = await removed.unsaid();
  return among.filter((seq) => unsaid.has(seq));
}

describe("the turns a removed note was said in", () => {
  it("leave out the person's message and your Sylo's replies to it in its thread, up to their next message there, and nothing of other threads", async () => {
    await withRig("removed-notes-turns", async ({ removed, say, reply }) => {
      const said = await say("remember I'm thinking of proposing to Ines in December");
      const side = await say("what's a good gift for a sister?", "side-1");
      const noted = await reply("Noted: you're thinking of proposing to Ines in December.");
      const sideReply = await reply("Something for her flat, maybe.", "side-1");
      const also = await reply("Want me to remind you in November?");
      const next = await say("we adopted a beagle from the shelter in June");
      const after = await reply("A beagle! Lovely.");
      const all = [said, side, noted, sideReply, also, next, after];
      expect(await leftOut(removed, all)).toEqual([]);
      expect(await removed.removed([{ id: 1, seqs: [said] }], AT)).toBe(true);
      expect(await leftOut(removed, all)).toEqual([said, noted, also]);
      // A chat's own turns read only its own: the main chat's here, none of the side chat's.
      expect((await removed.unsaid()).in(undefined).sort((a, b) => a - b)).toEqual([said, noted, also]);
      expect((await removed.unsaid()).in("side-1")).toEqual([]);
    });
  });

  it("leave out a reply written after the removal (the removing turn's own), and are read again only once the transcript moved on", async () => {
    await withRig("removed-notes-open", async ({ removed, say, reply }) => {
      const said = await say("remember I'm thinking of proposing to Ines in December");
      const noted = await reply("Noted.");
      const forget = await say("actually forget that, I don't want it written down anywhere");
      expect(await removed.removed([{ id: 1, seqs: [said, forget] }], AT)).toBe(true);
      expect(await leftOut(removed, [said, noted, forget])).toEqual([said, noted, forget]);
      const out = await reply("Done, the note about proposing to Ines is out.");
      expect(await leftOut(removed, [out])).toEqual([out]);
      // The person's next message ends that turn: it and what follows are read.
      const next = await say("what's the weather tomorrow?");
      const answer = await reply("Sunny.");
      expect(await leftOut(removed, [next, answer])).toEqual([]);
    });
  });

  it("are read again once the note is put back, keep only the newest removals, and read a record of the wrong shape as none", async () => {
    await withRig("removed-notes-back", async ({ store, removed, say }) => {
      const first = await say("remember the spare key is with Ana");
      const second = await say("remember my locker code is 4412");
      expect(await removed.removed([{ id: 7, seqs: [first] }], AT)).toBe(true);
      expect(await removed.removed([{ id: 8, seqs: [second] }], AT)).toBe(true);
      await removed.putBack(7);
      expect(await leftOut(removed, [first, second])).toEqual([second]);
      // A seq of no message kept is passed over, and a removal with none keeps nothing.
      expect(await removed.removed([{ id: 9, seqs: [9999] }], AT)).toBe(false);
      // The oldest removals go first past the most kept.
      for (let id = 100; id < 100 + MAX_REMOVED_NOTES; id += 1) {
        await removed.removed([{ id, seqs: [first] }], AT);
      }
      const kept = JSON.parse(new TextDecoder().decode(await store.checkpoints.get(REMOVED_NOTES_KEY))) as { notes: { note: number }[] };
      expect(kept.notes).toHaveLength(MAX_REMOVED_NOTES);
      expect(kept.notes.map((note) => note.note)).not.toContain(8);
      // Numbers and thread ids only: no word of a message is kept.
      expect(JSON.stringify(kept)).not.toMatch(/key|Ana|locker/u);
      // A record that isn't of its shape is none, never a throw at a read of their history.
      await store.checkpoints.put(REMOVED_NOTES_KEY, new TextEncoder().encode("not json"));
      const anew = new RemovedNotes({ checkpoints: store.checkpoints, transcript: store.transcript });
      expect((await anew.unsaid()).none).toBe(true);
    });
  });

  it("tell an item of the Journal read from one of those messages, in its thread", () => {
    const unsaid = new Unsaid(
      new Map<number, string | undefined>([
        [4, undefined],
        [5, undefined],
        [9, "side-1"],
      ]),
    );
    expect(unsaid.restsOn([{ unit: "chat:main", lo: 3, hi: 4 }])).toBe(true);
    expect(unsaid.restsOn([{ unit: "chat:main", lo: 6, hi: 12 }])).toBe(false);
    expect(unsaid.restsOn([{ unit: "chat:side-1", thread: "side-1", lo: 8, hi: 9 }])).toBe(true);
    // The same seq in the range of another thread is no message of it.
    expect(unsaid.restsOn([{ unit: "chat:side-2", thread: "side-2", lo: 1, hi: 20 }])).toBe(false);
    expect(unsaid.restsOn([{ unit: "task:r-1" }])).toBe(false);
    expect(unsaid.restsOn(undefined)).toBe(false);
  });
});

describe("a note removed on the person's word", () => {
  it("by `sylo note remove` in their own turn: the turn that kept it and the one that removed it are left out, and the removal says so", async () => {
    await withRig("removed-notes-turn", async ({ desk, removed, say, reply, failed }) => {
      const said = await say("remember I'm thinking of proposing to Ines in December");
      const keeping = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => said });
      const note = await keeping.add("Thinking of proposing to Ines in December", AT, { outside: false });
      const noted = await reply("Noted.");
      const other = await say("we adopted a beagle from the shelter in June");
      const forget = await say("actually forget that, I don't want it written down anywhere");
      const removing = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => forget });
      expect(await removing.removeSeen([{ id: note.id, version: note.version }], AT + 10)).toMatchObject({ outcome: "done", unsaid: true });
      expect(await leftOut(removed, [said, noted, other, forget])).toEqual([said, noted, forget]);
      // Put back in its ten minutes, by a turn: its chats are read again.
      await removing.restore(note.id, { text: "Thinking of proposing to Ines in December" }, AT + 20);
      expect(await leftOut(removed, [said, noted, forget])).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  it("by a removal in the app: the turn that kept it is left out, and a put-back in the app reads it again", async () => {
    await withRig("removed-notes-app", async ({ desk, removed, say, reply, sent, failed }) => {
      const said = await say("remember my old work email is priya.n@halcyon.example.com");
      const keeping = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => said });
      const note = await keeping.add("Old work email is priya.n@halcyon.example.com", AT, { outside: false });
      const noted = await reply("Noted your old work email.");
      const socket = {} as WebSocket;
      await desk.op(socket, { type: "notes_remove", opId: "op-1", store: desk.marker(), notes: [{ note: note.id, version: note.version }] });
      expect(sent.findLast((frame) => frame.type === "note_result")).toMatchObject({ outcome: "done", notes: [note.id] });
      expect(await leftOut(removed, [said, noted])).toEqual([said, noted]);
      await desk.op(socket, { type: "note_restore", opId: "op-2", store: desk.marker(), note: note.id, text: "Old work email is priya.n@halcyon.example.com" });
      expect(sent.findLast((frame) => frame.type === "note_result")).toMatchObject({ outcome: "done" });
      expect(await leftOut(removed, [said, noted])).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  it("not by the sweep, a task or an import: their removals leave every chat as it was", async () => {
    await withRig("removed-notes-not-asked", async ({ desk, removed, say }) => {
      const said = await say("my favourite beer is Guinness");
      const keeping = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => said });
      const note = await keeping.add("Favourite beer is Guinness", AT, { outside: false });
      const sweep = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "sweep", thread: () => undefined });
      const removal = await sweep.removeSeen([{ id: note.id, version: note.version }], AT + 1);
      expect(removal).toMatchObject({ outcome: "done" });
      expect(removal).not.toHaveProperty("unsaid");
      expect((await removed.unsaid()).none).toBe(true);
    });
  });
});
