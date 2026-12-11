// The one-time move of the person's details out of their notes, in workerd, over a plaintext store with a fake model: which notes it sends, what it
// keeps and archives, that a second pass adds nothing, and that a model that fails or a busy object holds it back.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Note } from "@sylo/loop/store";
import { applyDetailChange, type Detail, unnamedDetail, type WriteOrigin } from "@sylo/protocol/client/details";
import { describe, expect, it } from "vitest";
import { DetailsMoveDesk } from "./details-move-desk.ts";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelModel } from "./note-labels.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

/** A detail's id for a test: `d-` and ten letters, a new one for each `n`. */
function testId(n: number): string {
  return `d-aaaaaaaa${String.fromCharCode(97 + Math.floor(n / 26))}${String.fromCharCode(97 + (n % 26))}`;
}

const AT = Date.UTC(2026, 9, 23, 9);

function askedOf(user: string): { n: number; text: string }[] {
  return JSON.parse(user.match(/<notes>\n(.*?)\n<\/notes>/su)?.[1] ?? "[]") as { n: number; text: string }[];
}

interface Rig {
  readonly desk: DetailsMoveDesk;
  readonly store: PlainStore;
  readonly asked: { n: number; text: string }[][];
  readonly details: { list: readonly Detail[]; origins: (WriteOrigin | undefined)[] };
  readonly flags: { busy: boolean; fail: boolean; changed: number };
  readonly kv: DurableObjectStorage["kv"];
  readonly logs: { event: LogEvent; fields: LogFields }[];
  readonly note: (id: number) => Promise<Note | undefined>;
}

async function withRig<T>(name: string, answer: (asked: { n: number; text: string }[]) => unknown, run: (rig: Rig) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const asked: Rig["asked"] = [];
    const logs: Rig["logs"] = [];
    const details: Rig["details"] = { list: [], origins: [] };
    const flags: Rig["flags"] = { busy: false, fail: false, changed: 0 };
    let ids = 0;
    const model: LabelModel = async ({ user }) => {
      const notes = askedOf(user);
      asked.push(notes);
      return flags.fail ? { costUsd: 0.0001 } : { text: JSON.stringify(answer(notes)), costUsd: 0.0001 };
    };
    const desk = new DetailsMoveDesk({
      log: (event, fields) => {
        logs.push({ event, fields });
      },
      storage: state.storage,
      notes: store.notes,
      step: (task) => task(store.notes),
      keep: async (change, origin) => {
        details.origins.push(origin);
        // the store's own gate, as the edge's `Details` meets it before keeping anything
        const unnamed = unnamedDetail(change, origin ?? {});
        if (unnamed !== undefined) {
          return unnamed;
        }
        const made = applyDetailChange(details.list, change, AT, () => testId(ids++));
        if (made.ok) {
          details.list = made.list;
        }
        return made;
      },
      values: async () => details.list.map((detail) => detail.value),
      model: () => model,
      ready: () => true,
      connected: () => true,
      busy: () => flags.busy,
      changed: () => {
        flags.changed += 1;
      },
      keepAlive: () => undefined,
      failed: (error) => {
        throw error;
      },
      now: () => AT,
    });
    return run({
      desk,
      store,
      asked,
      details,
      flags,
      logs,
      kv: state.storage.kv,
      note: async (id) => (await store.notes.list({ limit: 50 })).find((note) => note.id === id),
    });
  });
}

describe("the move of details out of notes", () => {
  it("sends only the person's own notes that could hold a detail, keeps what stands in their words, and archives a note that said nothing else", async () => {
    await withRig(
      "details-move-1",
      (asked) => ({
        found: asked.flatMap(({ n, text }) => {
          if (text.startsWith("Phone")) {
            return [{ n, type: "phone", value: "+44 7700 900123", says: "Phone number is", label: "Mobile", whole: true }];
          }
          if (text.startsWith("Works")) {
            return [{ n, type: "email", value: "ana@work.example.com", says: "email", label: "Work", whole: false }];
          }
          // A value the note never says is not believed.
          return [{ n, type: "email", value: "someone@example.com", whole: true }];
        }),
      }),
      async (rig) => {
        const phone = await rig.store.notes.add("Phone number is +44 7700 900123", AT, { outside: false, by: "you" });
        const work = await rig.store.notes.add("Works at Example Ltd, email ana@work.example.com", AT, { outside: false, by: "you" });
        // Learned from somewhere else, with none of the person's words: never sent.
        const billing = await rig.store.notes.add("Billing email is billing@example.net", AT, { outside: false, by: "sylo" });
        const sister = await rig.store.notes.add("Mira's number is +44 7700 900456", AT, {
          outside: false,
          by: "you",
          about: [{ name: "Mira", kind: "person" }],
        });
        await rig.store.notes.add("Likes long walks", AT, { outside: false, by: "you" });
        const order = await rig.store.notes.add("Order 123456 arrives Friday", AT, { outside: false, by: "you" });
        await rig.desk.run();
        expect(rig.asked.flat().map(({ n }) => n)).toEqual([phone.id, work.id, order.id]);
        expect(rig.asked.flat().some(({ n }) => n === sister.id || n === billing.id)).toBe(false);
        expect(rig.details.list.map((detail) => [detail.type, detail.value, detail.label])).toEqual([
          ["phone", "+44 7700 900123", "Mobile"],
          ["email", "ana@work.example.com", "Work"],
        ]);
        expect((await rig.note(phone.id))?.faded).toBe(true);
        expect((await rig.note(work.id))?.faded).toBeUndefined();
        expect((await rig.note(order.id))?.faded).toBeUndefined();
        expect(rig.desk.done).toBe(true);
        expect(rig.logs.at(-1)?.fields).toMatchObject({ outcome: "done", calls: 1, sent: 3, moved: 2, archived: 1 });

        // Once: a second pass asks nothing and adds nothing.
        await rig.desk.run();
        expect(rig.asked).toHaveLength(1);
        expect(rig.details.list).toHaveLength(2);
      },
    );
  });

  it("keeps a value only as the words it says name it, in the note: a company's account number, however the model sorts it, is no detail", async () => {
    await withRig(
      "details-move-names",
      (asked) => ({
        found: asked.map(({ n, text }) => {
          if (text.includes("CityPower")) {
            return { n, type: "id", value: "5540 8821 03", says: "account number", label: "CityPower", whole: false };
          }
          if (text.includes("Hydro")) {
            return { n, type: "other", value: "5540 8821 04", says: "account number", label: "Hydro", whole: false };
          }
          return { n, type: "id", value: "X1234567", says: "my driving licence", label: "Licence", whole: false };
        }),
      }),
      async (rig) => {
        await rig.store.notes.add("My CityPower account number is 5540 8821 03", AT, { outside: false, by: "you" });
        await rig.store.notes.add("The Hydro account number is 5540 8821 04", AT, { outside: false, by: "you" });
        await rig.store.notes.add("My passport number is X1234567", AT, { outside: false, by: "you" });
        await rig.desk.run();
        // the model gave the first words the note does hold beside the number: the store can't read what they mean, so the words and the model's rules do (the prompt says never a company's
        // account number); the second is typed other and never reaches the store, the third gives words the note never says: only the first is kept
        expect(rig.details.list.map((detail) => detail.value)).toEqual(["5540 8821 03"]);
        expect(rig.details.origins.map((origin) => origin?.says)).toEqual(["account number", "my driving licence"]);
        expect(rig.details.origins[0]?.quotes?.[0]).toContain("CityPower account number is 5540 8821 03");
      },
    );
  });

  it("holds the pass where it was when the model fails, and goes on from there", async () => {
    await withRig(
      "details-move-2",
      (asked) => ({ found: asked.map(({ n }) => ({ n, type: "phone", value: "+44 7700 900123", says: "My mobile is", whole: false })) }),
      async (rig) => {
        await rig.store.notes.add("My mobile is +44 7700 900123", AT, { outside: false, by: "you" });
        rig.flags.fail = true;
        await rig.desk.run();
        expect(rig.desk.done).toBe(false);
        expect(rig.details.list).toHaveLength(0);
        expect(rig.logs.at(-1)?.fields).toMatchObject({ outcome: "failed" });
        rig.flags.fail = false;
        await rig.desk.run();
        expect(rig.desk.done).toBe(true);
        expect(rig.details.list.map((detail) => detail.value)).toEqual(["+44 7700 900123"]);
      },
    );
  });

  it("makes no call while the object is busy", async () => {
    await withRig(
      "details-move-3",
      () => ({ found: [] }),
      async (rig) => {
        await rig.store.notes.add("My mobile is +44 7700 900123", AT, { outside: false, by: "you" });
        rig.flags.busy = true;
        await rig.desk.run();
        expect(rig.asked).toHaveLength(0);
        expect(rig.desk.done).toBe(false);
      },
    );
  });

  it("goes through the notes once more for a pass of the first version: a note it covered that holds a detail the person keeps now is masked by code, nothing is asked or put back", async () => {
    await withRig(
      "details-move-4",
      (asked) => ({ found: asked.map(({ n }) => ({ n, type: "id", value: "Locker 44711B", says: "Locker", label: "Gym", whole: false })) }),
      async (rig) => {
        const mixed = await rig.store.notes.add("Keeps Locker 44711B at the pool, the one by the window", AT, { outside: false, by: "you" });
        const gone = await rig.store.notes.add("Her old locker was Locker 99201C at the pool, now given up", AT, { outside: false, by: "you" });
        expect((await rig.note(mixed.id))?.sensitive).toBeUndefined();
        // the person keeps one of the two addresses; the other they took out after the first version ran
        rig.details.list = [{ id: testId(0), type: "other", value: "Locker 44711B", label: "Gym", at: AT } as Detail];
        // the first version left this account's pass done, with no version in its state
        rig.kv.put("details.move", { upto: gone.id, next: gone.id, done: true });
        expect(rig.desk.done).toBe(false);
        await rig.desk.run();
        expect(rig.asked).toHaveLength(0);
        expect((await rig.note(mixed.id))?.sensitive).toBe(true);
        expect((await rig.note(gone.id))?.sensitive).toBeUndefined();
        expect(rig.details.list).toHaveLength(1);
        expect(rig.logs.at(-1)?.fields).toMatchObject({ outcome: "done", moved: 0, archived: 0, masked: 1 });
        expect(rig.flags.changed).toBe(1);
        expect(rig.desk.done).toBe(true);
      },
    );
  });

  it("moves, by code and with no call, the notes that state the person's own birthday or name, once; a pass of version 2 runs once more for them", async () => {
    await withRig(
      "details-move-6",
      () => ({ found: [] }),
      async (rig) => {
        const typed = (text: string, key: string, value: string, over: Record<string, unknown> = {}) =>
          rig.store.notes.add(text, AT, { outside: false, by: "sylo", key, value, ...over });
        const birthday = await typed("Your birthday is May 3, 1990.", "birthday", "1990-05-03");
        const legal = await typed("Your legal name is Jack Kim.", "legal_name", "Jack Kim");
        const maya = await typed("Maya's birthday is June 1.", "birthday", "--06-01", { about: [{ name: "Maya", kind: "person" }] });
        const wrote = await typed("Your birthday is June 9, 1991.", "birthday", "1991-06-09", { by: "you" });
        const based = await typed("You live in Lisbon.", "based_in", "Lisbon");
        // typed so, but said of a wife, of a person the notes name without the subject tagged, or pinned by the person
        const wife = await typed("Your wife's birthday is May 3.", "birthday", "--05-03");
        const named = await typed("Maya's birthday is June 2.", "birthday", "--06-02");
        const unpinned = await typed("Your birthday is June 9, 1991.", "birthday", "1991-06-09");
        const set = await rig.store.notes.edit(unpinned.id, unpinned.version, { importance: 0.9 }, AT, "you");
        expect(set.outcome).toBe("done");
        const pinned = unpinned;
        // version 2 finished this account's pass
        rig.kv.put("details.move", { version: 2, upto: pinned.id, next: pinned.id, done: true });
        expect(rig.desk.done).toBe(false);
        await rig.desk.run();
        expect(rig.asked).toHaveLength(0);
        expect(rig.details.list.map((detail) => [detail.type, detail.value])).toEqual([
          ["birthday", "1990-05-03"],
          ["name", "Jack Kim"],
        ]);
        expect(rig.details.list[1]?.label).toBe("Legal name");
        expect((await rig.note(birthday.id))?.faded).toBe(true);
        expect((await rig.note(legal.id))?.faded).toBe(true);
        // a fact about another person, one the person wrote, and one of another key stay notes
        for (const stays of [maya, wrote, based, wife, named, pinned]) {
          expect((await rig.note(stays.id))?.faded).not.toBe(true);
        }
        expect(rig.logs.at(-1)?.fields).toMatchObject({ outcome: "done", moved: 2, archived: 2 });
        expect(rig.desk.done).toBe(true);
        // made again, it adds nothing
        await rig.desk.run();
        expect(rig.details.list).toHaveLength(2);
      },
    );
  });

  it("asks about a note newer than the first version's pass, as ever, and leaves a note the person unmarked", async () => {
    await withRig(
      "details-move-5",
      (asked) => ({ found: asked.map(({ n }) => ({ n, type: "id", value: "Locker 44711B", says: "Locker", label: "Gym", whole: false })) }),
      async (rig) => {
        const old = await rig.store.notes.add("Keeps Locker 44711B at the pool, by the window", AT, { outside: false, by: "you" });
        rig.kv.put("details.move", { upto: old.id, next: old.id, done: true });
        const fresh = await rig.store.notes.add("Locker 44711B again from spring, close to the showers", AT, { outside: false, by: "you" });
        rig.details.list = [{ id: testId(0), type: "other", value: "Locker 44711B", label: "Gym", at: AT } as Detail];
        // the person marked it, then took the mark off
        const marked = await rig.store.notes.edit(old.id, old.version, { sensitive: true }, AT, "you");
        const version = marked.outcome === "done" ? marked.note.version : old.version;
        await rig.store.notes.edit(old.id, version, { sensitive: false }, AT, "you");
        expect((await rig.note(old.id))?.unmarked).toBe(true);
        await rig.desk.run();
        expect(rig.asked.flat().map((each) => each.n)).toEqual([fresh.id]);
        expect((await rig.note(old.id))?.sensitive).not.toBe(true);
        expect((await rig.note(fresh.id))?.sensitive).toBe(true);
      },
    );
  });
});
