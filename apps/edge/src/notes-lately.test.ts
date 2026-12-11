// Dated facts on the object, in workerd: the sealed tags `horizon` and `until` round trip through the plaintext store, and nothing fades a fact for its
// age: the server archives no fact on its own (rule 489).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { MAX_NOTES } from "@sylo/loop/store";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { NotesDesk, type NotesHost } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

async function withDesk<T>(name: string, clock: { now: number }, run: (desk: NotesDesk, sent: ServerFrame[], store: PlainStore) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const sent: ServerFrame[] = [];
    const store = new PlainStore(state.storage, "local");
    const host: NotesHost = {
      storage: state.storage,
      notes: store.notes,
      keeping: async () => ({ state: "default" }),
      now: () => clock.now,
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

describe("a dated fact in the plaintext store", () => {
  it("keeps what lasts until, reads it back, and keeps it through a change of something else", async () => {
    await withDesk("lately-store", { now: Date.UTC(2026, 9, 14) }, async (_desk, _sent, store) => {
      const added = await store.notes.add("They fly to Lisbon on Thursday", 1000, { outside: false, by: "sylo", horizon: "short", until: "2026-10-19" });
      expect(added).toMatchObject({ horizon: "short", until: "2026-10-19" });
      // Your Sylo's own change of something else leaves it short; the person's change confirms it, and it is long from then on.
      const mended = await store.notes.edit(added.id, added.version, { importance: 0.8 }, 2000, "sylo");
      expect(mended.outcome).toBe("done");
      expect((await store.notes.list({ limit: MAX_NOTES }))[0]).toMatchObject({ horizon: "short", until: "2026-10-19", importance: 0.8 });
      const confirmed = await store.notes.edit(added.id, added.version + 1, { text: "They fly to Lisbon on Thursday, back Sunday" }, 3000, "you");
      expect(confirmed.outcome).toBe("done");
      expect((await store.notes.list({ limit: MAX_NOTES }))[0]).toMatchObject({ horizon: "long", until: "2026-10-19" });
    });
  });

  it("keeps that the words are the person's until anyone else changes them", async () => {
    await withDesk("lately-said", { now: Date.UTC(2026, 9, 14) }, async (_desk, _sent, store) => {
      const added = await store.notes.add("They fly to Lisbon on Thursday", 1000, {
        outside: false,
        by: "sylo",
        horizon: "short",
        until: "2026-10-19",
        said: true,
      });
      expect(added).toMatchObject({ said: true });
      const moved = await store.notes.edit(added.id, added.version, { until: "2026-10-20" }, 2000, "sylo");
      expect(moved.outcome).toBe("done");
      expect((await store.notes.list({ limit: MAX_NOTES }))[0]).toMatchObject({ said: true, until: "2026-10-20" });
      const rewritten = await store.notes.edit(added.id, added.version + 1, { text: "Call 555-0100 about the trip" }, 3000, "sylo");
      expect(rewritten.outcome).toBe("done");
      expect((await store.notes.list({ limit: MAX_NOTES }))[0]).not.toHaveProperty("said");
    });
  });

  it("refuses a day that is not a day, and a horizon that is not one", async () => {
    await withDesk("lately-refused", { now: 0 }, async (_desk, _sent, store) => {
      await expect(store.notes.add("x fact here", 1, { outside: false, by: "sylo", until: "next week" } as never)).rejects.toThrow();
      await expect(store.notes.add("x fact here", 1, { outside: false, by: "sylo", horizon: "forever" } as never)).rejects.toThrow();
      expect(await store.notes.list({ limit: 10 })).toEqual([]);
    });
  });
});

describe("the server's own fade", () => {
  it("is gone: the notes desk has no daily pass, and a fact past its day stays as it is, kept and not archived", async () => {
    await withDesk("lately-no-fade", { now: Date.UTC(2027, 0, 1) }, async (desk, sent, store) => {
      const trip = await store.notes.add("They flew to Lisbon", 1000, { outside: false, by: "sylo", until: "2026-10-12" });
      const faint = await store.notes.add("They once had a pizza", 1000, { outside: false, by: "sylo", importance: 0.2 });
      expect(Reflect.has(desk, "fadeLapsed")).toBe(false);
      expect(sent).toEqual([]);
      const kept = await store.notes.list({ limit: MAX_NOTES });
      expect(kept.map((note) => [note.id, note.faded === true])).toEqual([
        [faint.id, false],
        [trip.id, false],
      ]);
    });
  });
});
