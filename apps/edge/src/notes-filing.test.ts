// The slot filing at the notes desk (lab, `filesNotes`): a note a turn keeps that code gave no slot is shown to the background model after the command returns, the
// checked answer is written onto it (its key) and the note it replaces is faded behind it, the call stands under the day's cap, and nothing is called without the flag.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { FilingModel } from "@sylo/loop/filing";
import type { NoteStore } from "@sylo/loop/store";
import { type Gone, valueGone } from "@sylo/protocol/client/details";
import { describe, expect, it } from "vitest";
import type { Log } from "./log.ts";
import { NotesDesk, type NotesHost, type NoteWork } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { newMarkKey, RemovedValues, valueDigest } from "./removed-values.ts";
import { syloStub } from "./sylo.ts";
import { keptByKeeper } from "./test-kept.ts";

const NOW = Date.UTC(2026, 10, 12, 12);

interface Rig {
  readonly desk: NotesDesk;
  readonly store: PlainStore["notes"];
  readonly calls: string[];
  readonly logs: string[];
}

/** A desk over a plain store whose mode files (`filing`) with a model that answers `reply`, or does not file at all. */
async function setUp<T>(
  name: string,
  filing:
    | { readonly reply: (user: string) => string; readonly delayMs?: number; readonly removed?: RemovedValues; readonly accountAllows?: number }
    | undefined,
  body: (rig: Rig) => Promise<T>,
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local").notes;
    const calls: string[] = [];
    const logs: string[] = [];
    const model: FilingModel | undefined =
      filing === undefined
        ? undefined
        : async (request) => {
            // The account's day used up: the model layer sends no call and answers no text.
            if (filing.accountAllows !== undefined && calls.length >= filing.accountAllows) {
              return {};
            }
            calls.push(request.user);
            if (filing.delayMs !== undefined) {
              await new Promise((resolve) => setTimeout(resolve, filing.delayMs));
            }
            return { text: filing.reply(request.user) };
          };
    const log: Log = (event, fields) => {
      logs.push(
        `${event} ${Object.entries(fields)
          .map(([key, value]) => `${key}=${String(value)}`)
          .join(" ")}`,
      );
    };
    const host: NotesHost = {
      storage: state.storage,
      notes: store as NoteStore,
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
      log,
      oneNote: () => true,
      supersedes: () => true,
      ...(filing === undefined
        ? {}
        : {
            filing: () => ({
              model,
              near: async () => [],
              ...(filing.removed === undefined ? {} : { removed: async () => filing.removed as RemovedValues }),
            }),
          }),
    };
    return body({ desk: keptByKeeper(new NotesDesk(host)), store, calls, logs });
  });
}

/** What a person's own turn is: the chat, started by them, answering message 3. */
const turn: NoteWork = {
  source: () => ({ app: "chat", by: "person" }),
  outside: () => false,
  thread: () => undefined,
  seq: () => 3,
  said: async () => "I moved to Lisbon",
  cause: "turn",
  turn: "t-1",
};

async function removedPassport(): Promise<RemovedValues> {
  const mark = await valueGone([], { type: "id", value: "C83920174" }, undefined, NOW, newMarkKey(), valueDigest);
  return new RemovedValues(mark === undefined ? [] : ([mark] satisfies Gone[]));
}

const MOVED = (id: number): string =>
  JSON.stringify({ subject: "me", attribute: "city", kind: "state", scope: "durable", domain: "home", replaces: id, replacesAttribute: "city", stated: true });

describe("a note code gave no slot is filed after its command returns (lab, filesNotes)", () => {
  it("writes the attribute, topic and kind onto it and logs counts alone; a note the person wrote is not faded behind it", async () => {
    await setUp("filing-desk-replaces", { reply: () => MOVED(1) }, async ({ desk, store, calls, logs }) => {
      const porto = await store.add("Lives in Porto", NOW - 1000, { outside: false, by: "you", key: "city" });
      const moved = await desk.announcing(turn).add("Moved to Lisbon", NOW, { outside: false });
      await desk.filingSettled();
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("Lives in Porto");
      const [now] = await store.list({ limit: 1, before: moved.id + 1 });
      expect(now).toMatchObject({ key: "city", topic: "home", claim: "state" });
      const [old] = await store.list({ limit: 1, before: porto.id + 1 });
      // The floor under every background pass (`NotesDesk.#floor`): the filing's replacement of a note the person wrote is refused, and the new note is kept beside it.
      expect(old?.faded).toBeUndefined();
      expect(old?.replacedBy).toBeUndefined();
      expect(logs.filter((line) => line.startsWith("note.filed"))).toHaveLength(1);
      expect(logs.join("\n")).not.toMatch(/lisbon|porto/iu);
    });
  });

  it("leaves lives in Porto alone when the new note is an event, though the model names it", async () => {
    await setUp(
      "filing-desk-event",
      {
        reply: () =>
          JSON.stringify({ subject: "me", attribute: "city", kind: "event", scope: "durable", replaces: 1, replacesAttribute: "city", stated: true }),
      },
      async ({ desk, store }) => {
        const porto = await store.add("Lives in Porto", NOW - 1000, { outside: false, by: "you", key: "city" });
        const dinner = await desk.announcing(turn).add("Had dinner in Lisbon on Friday", NOW, { outside: false });
        await desk.filingSettled();
        const [old] = await store.list({ limit: 1, before: porto.id + 1 });
        expect(old?.faded).toBeUndefined();
        const [now] = await store.list({ limit: 1, before: dinner.id + 1 });
        expect(now).toMatchObject({ key: "city", claim: "event" });
      },
    );
  });

  it("makes no call for a note code already gave a slot, for a task's note, or when the mode does not file", async () => {
    await setUp("filing-desk-code-slot", { reply: () => MOVED(1) }, async ({ desk, calls }) => {
      await desk.announcing(turn).add("Prefers the aisle seat", NOW, { outside: false });
      await desk.announcing(turn).add("Moved to Lisbon", NOW, { outside: false, key: "city" });
      await desk.announcing({ ...turn, cause: "run", runId: "run-1" }).add("Moved to Faro", NOW, { outside: true });
      await desk.filingSettled();
      expect(calls).toHaveLength(0);
    });
    await setUp("filing-desk-off", undefined, async ({ desk, store, calls }) => {
      await store.add("Lives in Porto", NOW - 1000, { outside: false, by: "you", key: "city" });
      const moved = await desk.announcing(turn).add("Moved to Lisbon", NOW, { outside: false });
      await desk.filingSettled();
      expect(calls).toHaveLength(0);
      expect((await store.list({ limit: 1, before: moved.id + 1 }))[0]?.key).toBeUndefined();
    });
  });

  it("the next render waits for a filing that is pending, then reads its key", async () => {
    await setUp("filing-desk-pending", { reply: () => MOVED(1), delayMs: 80 }, async ({ desk, store }) => {
      await store.add("Lives in Porto", NOW - 1000, { outside: false, by: "you", key: "city" });
      const moved = await desk.announcing(turn).add("Moved to Lisbon", NOW, { outside: false });
      expect((await store.list({ limit: 1, before: moved.id + 1 }))[0]?.key).toBeUndefined();
      await desk.filingSettled();
      expect((await store.list({ limit: 1, before: moved.id + 1 }))[0]?.key).toBe("city");
    });
  });
});

describe("a value the person took out of Personal Info never reaches the filing model", () => {
  it("is in neither the new note nor a nearby note of the call, and a new note that holds one is not filed at all", async () => {
    const removed = await removedPassport();
    await setUp("filing-desk-removed", { reply: () => MOVED(1), removed }, async ({ desk, store, calls, logs }) => {
      await store.add("Passport number C83920174 expires 2030", NOW - 2000, { outside: false, by: "you" });
      await store.add("Lives in Porto", NOW - 1000, { outside: false, by: "you", key: "city" });
      await desk.announcing(turn).add("Moved to Lisbon", NOW, { outside: false });
      await desk.filingSettled();
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("Lives in Porto");
      expect(calls[0]).not.toContain("C83920174");
      const held = await desk.announcing(turn).add("Moved to Faro, file ref C83920174", NOW, { outside: false });
      await desk.filingSettled();
      expect(calls).toHaveLength(1);
      expect(logs).toContain("note.filing_skipped code=unread");
      expect((await store.list({ limit: 1, before: held.id + 1 }))[0]?.key).toBeUndefined();
    });
  });
});

/** Waits until the model has been called, so a change after it lands while the call runs. */
async function untilCalled(calls: readonly string[]): Promise<void> {
  for (let tries = 0; calls.length === 0 && tries < 200; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("a filing is written only against the note the model was shown", () => {
  it("drops the answer when the note's words changed while the call ran", async () => {
    await setUp("filing-desk-version", { reply: () => MOVED(1), delayMs: 60 }, async ({ desk, store, calls }) => {
      await store.add("Lives in Porto", NOW - 1000, { outside: false, by: "you", key: "city" });
      const moved = await desk.announcing(turn).add("Moved to Lisbon", NOW, { outside: false });
      await untilCalled(calls);
      await store.edit(moved.id, moved.version, { importance: 0.9 }, NOW + 1, "you");
      await desk.filingSettled();
      expect((await store.list({ limit: 1, before: moved.id + 1 }))[0]?.key).toBeUndefined();
    });
  });

  it("drops the answer when the note it replaces changed while the call ran", async () => {
    await setUp("filing-desk-version-old", { reply: () => MOVED(1), delayMs: 60 }, async ({ desk, store, calls }) => {
      const porto = await store.add("Lives in Porto", NOW - 1000, { outside: false, by: "you", key: "city" });
      const moved = await desk.announcing(turn).add("Moved to Lisbon", NOW, { outside: false });
      await untilCalled(calls);
      await store.edit(porto.id, porto.version, { importance: 0.9 }, NOW + 1, "you");
      await desk.filingSettled();
      expect((await store.list({ limit: 1, before: moved.id + 1 }))[0]?.key).toBeUndefined();
      expect((await store.list({ limit: 1, before: porto.id + 1 }))[0]?.faded).toBeUndefined();
    });
  });
});

describe("the filing call has no day count of its own (the upkeep's hook, fileNotes)", () => {
  // Breaks if the filing counts its calls a day again: the 61st note waiting gets its call, and the account's ceiling is the one limit.
  it("makes a call for each note past the old sixty a day, and where the account's day is used up ends quietly with nothing reported", async () => {
    await setUp("filing-desk-past-sixty", { reply: () => "no slot", accountAllows: 70 }, async ({ desk, store, calls, logs }) => {
      const ids: number[] = [];
      for (let at = 0; at < 72; at += 1) {
        ids.push((await store.add(`Likes dish number ${at} at the corner place`, NOW - 1000 + at, { outside: false, by: "you" })).id);
      }
      // The rig's `failed` throws: a refused call reported as a failure would fail the run.
      const done = await desk.fileNotes(ids);
      expect(calls).toHaveLength(70);
      expect(done).toEqual({ filed: 0, replaced: 0, skipped: 72 });
      expect(logs.some((line) => line.includes("code=capped"))).toBe(false);
      expect((await store.list({ limit: 100 })).every((each) => each.key === undefined)).toBe(true);
    });
  });
});

describe("the notes the upkeep's filing part offers to the filing call (unfiledIds)", () => {
  it("names the live notes code gave no slot, newest first, never one with a slot, outside words, an import, a sensitive one or one it offered before", async () => {
    await setUp("filing-desk-unfiled", { reply: () => "no slot" }, async ({ desk, store, calls }) => {
      const keyed = await store.add("Lives in Porto", NOW - 5000, { outside: false, by: "you", key: "city" });
      const outside = await store.add("A page says the shop opens at nine", NOW - 4000, { outside: true, by: "you" });
      const imported = await store.add("Likes the window seat", NOW - 3000, { outside: false, by: "import" });
      const first = await store.add("Prefers tea in the evening", NOW - 2000, { outside: false, by: "you" });
      const second = await store.add("Walks the dog after lunch", NOW - 1000, { outside: false, by: "you" });
      const ids = await desk.unfiledIds(10);
      expect(ids).toEqual([second.id, first.id]);
      expect(ids).not.toContain(keyed.id);
      expect(ids).not.toContain(outside.id);
      expect(ids).not.toContain(imported.id);
      expect(await desk.unfiledIds(1)).toEqual([second.id]);
      await desk.fileNotes([second.id]);
      expect(calls).toHaveLength(1);
      expect(await desk.unfiledIds(10)).toEqual([first.id]);
    });
    await setUp("filing-desk-unfiled-off", undefined, async ({ desk, store }) => {
      await store.add("Prefers tea in the evening", NOW - 2000, { outside: false, by: "you" });
      expect(await desk.unfiledIds(10)).toEqual([]);
    });
  });
});
