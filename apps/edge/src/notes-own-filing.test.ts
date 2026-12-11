// Your Sylo's own filing of the notes it kept naming no subject (client protocol, rule 151). It keeps no count of its calls: the account's
// guard its model is built on is the one limit, and where that guard refuses a call as the account's day is used up (`day_limit`), the pass
// ends quietly and the notes of the chunks it never sent are put back to wait for the next pass, never let go unsent.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it, vi } from "vitest";
import type { LabelModel } from "./note-labels.ts";
import { NotesDesk, type NotesHost } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { keptByKeeper } from "./test-kept.ts";

const wire = vi.hoisted(() => ({ turn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.turn, labelModel: () => undefined }));

describe("your Sylo's own filing", () => {
  it("where the account's day refuses its call, files nothing, reports nothing and keeps the notes waiting until the day is back", async () => {
    await runInDurableObject(syloStub(env, "notes-own-filing-day"), async (_instance, state) => {
      const now = Date.now();
      // An older Sylo's day of 150 calls, all taken: nothing reads it now.
      state.storage.kv.put("notes.labelCalls", { since: now, calls: 150 });
      const plain = new PlainStore(state.storage, "local").notes;
      // The account's guard: while its day is used up it sends nothing and answers `day_limit`, as the metered layer does.
      const account: { spent: boolean } = { spent: true };
      let modelCalls = 0;
      const labeller: LabelModel = async ({ user }) => {
        if (account.spent) {
          return { costUsd: 0, failure: { code: "day_limit" } };
        }
        modelCalls += 1;
        const lines = JSON.parse(user.match(/<lines>\n(.*)\n<\/lines>$/su)?.[1] ?? "[]") as string[];
        return { text: JSON.stringify({ lines: lines.map((_line, at) => ({ n: at + 1, about: [{ name: "Ana", kind: "person" }] })) }), costUsd: 0.0004 };
      };
      const work: Promise<unknown>[] = [];
      const host: NotesHost = {
        storage: state.storage,
        notes: plain,
        keeping: async () => ({ state: "default" }),
        now: () => Date.now(),
        ready: () => true,
        broadcast: () => undefined,
        sendTo: () => undefined,
        rekey: () => undefined,
        serialize: (task) => task(),
        changed: () => undefined,
        failed: (error) => {
          throw error;
        },
        labeller: () => labeller,
        keepAlive: (each) => work.push(each),
      };
      const desk = keptByKeeper(new NotesDesk(host));
      // Some notes in the store, as a person has; one kept by a turn naming no subject.
      for (let at = 0; at < 50; at += 1) {
        await plain.add(`An older note number ${at}`, now, { outside: false, by: "you" });
      }
      const turn = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", turn: "t-1", thread: () => undefined });
      await turn.add("Ana has the keys to the flat", now, { outside: false });
      desk.ended({ turn: "t-1" });
      for (let pass = 0; pass < 4; pass += 1) {
        desk.fileKept();
        await Promise.all(work.splice(0));
      }
      // The guard sent nothing, and the host's `failed` (which throws) was never told.
      expect(modelCalls).toBe(0);
      expect(state.storage.kv.get("notes.unfiled")).toEqual([expect.objectContaining({ ended: true })]);
      account.spent = false;
      desk.fileKept();
      await Promise.all(work.splice(0));
      expect(modelCalls).toBe(1);
      expect((await plain.list({ limit: 100 })).find((note) => note.text === "Ana has the keys to the flat")?.about).toEqual([{ name: "Ana", kind: "person" }]);
      expect(state.storage.kv.get("notes.unfiled")).toBeUndefined();
    });
  }, 30_000);

  it("puts back the notes of a chunk it stopped before, when the account's day refused the call after the first", async () => {
    await runInDurableObject(syloStub(env, "notes-own-filing-unsent"), async (_instance, state) => {
      const now = Date.now();
      const plain = new PlainStore(state.storage, "local").notes;
      // The account's guard lets one more call go today: the first chunk's.
      const account = { left: 1 };
      let modelCalls = 0;
      const labeller: LabelModel = async ({ user }) => {
        if (account.left <= 0) {
          return { costUsd: 0, failure: { code: "day_limit" } };
        }
        account.left -= 1;
        modelCalls += 1;
        const lines = JSON.parse(user.match(/<lines>\n(.*)\n<\/lines>$/su)?.[1] ?? "[]") as string[];
        return { text: JSON.stringify({ lines: lines.map((_line, at) => ({ n: at + 1, about: [{ name: "Sara", kind: "person" }] })) }), costUsd: 0.0004 };
      };
      const work: Promise<unknown>[] = [];
      const host: NotesHost = {
        storage: state.storage,
        notes: plain,
        keeping: async () => ({ state: "default" }),
        now: () => Date.now(),
        ready: () => true,
        broadcast: () => undefined,
        sendTo: () => undefined,
        rekey: () => undefined,
        serialize: (task) => task(),
        changed: () => undefined,
        failed: (error) => {
          throw error;
        },
        labeller: () => labeller,
        keepAlive: (each) => work.push(each),
      };
      // Eighty facts of one shape (a call from Sara on a day) stand beside each other here, as eighty things the person said: one that took another's slot would retire it.
      const desk = keptByKeeper(new NotesDesk(host), { beside: true });
      const turn = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", turn: "t-1", thread: () => undefined });
      for (let at = 0; at < 80; at += 1) {
        await turn.add(`Sara called me on day ${at + 1}`, now, { outside: false });
      }
      desk.ended({ turn: "t-1" });
      desk.fileKept();
      await Promise.all(work.splice(0));
      expect(modelCalls).toBe(1);
      const kept = await plain.list({ limit: 100 });
      expect(kept.filter((note) => note.about !== undefined)).toHaveLength(50);
      // The second chunk's thirty were never sent: they wait, still marked as of work that ended, for the next pass.
      const waiting = state.storage.kv.get("notes.unfiled") as { id: number; ended?: true }[];
      expect(waiting).toHaveLength(30);
      expect(new Set(waiting.map((each) => each.id))).toEqual(new Set(kept.filter((note) => note.about === undefined).map((note) => note.id)));
      expect(waiting.every((each) => each.ended === true)).toBe(true);
      // The account's day back, they are filed.
      account.left = Number.POSITIVE_INFINITY;
      desk.fileKept();
      await Promise.all(work.splice(0));
      expect(modelCalls).toBe(2);
      expect((await plain.list({ limit: 100 })).filter((note) => note.about === undefined)).toHaveLength(0);
      expect(state.storage.kv.get("notes.unfiled")).toBeUndefined();
    });
  }, 30_000);
});
